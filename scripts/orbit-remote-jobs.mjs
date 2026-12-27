// Import on the provider side. This adapter never accepts shell commands,
// credentials for other services or a job ID that the provider did not publish.
import { startDetached } from "./lib/detached-job.mjs";
import { createServer } from "node:http";
import { timingSafeEqual, randomUUID } from "node:crypto";

import { createRequire } from "node:module";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";

// One private file per provider endpoint. A committed reservation precedes the
// callback. A lost callback result is never permission to reissue the action.
function openJournal(path) {
  if (!isAbsolute(path)) throw Error("Expected an absolute receipt file path");
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.nlink !== 1)
      throw Error("Use a private, owner-only receipt file");
  } finally {
    closeSync(fd);
  }
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, binding TEXT NOT NULL, reply TEXT, at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS outcomes(id TEXT PRIMARY KEY, job TEXT NOT NULL, at INTEGER NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS live_jobs(id TEXT PRIMARY KEY, job TEXT NOT NULL, at INTEGER NOT NULL)",
  );
  const prune = () => {
    db.exec(
      "DELETE FROM outcomes WHERE at < unixepoch()-604800; DELETE FROM requests WHERE at < unixepoch()-604800 AND reply IS NOT NULL",
    );
  };
  prune();
  return {
    remember(job) {
      // A snapshot is evidence of an observed job, never a live process handle.
      const snapshot = { ...job, actions: [], uncertain: true };
      db.prepare("INSERT OR REPLACE INTO live_jobs VALUES(?,?,unixepoch())").run(
        job.id,
        JSON.stringify(snapshot),
      );
    },
    missing() {
      return db
        .prepare(
          "SELECT job FROM live_jobs WHERE NOT EXISTS (SELECT 1 FROM outcomes WHERE outcomes.id=live_jobs.id) ORDER BY at DESC,rowid DESC LIMIT 64",
        )
        .all()
        .map((r) => JSON.parse(r.job));
    },
    reserve(id, binding) {
      prune();
      db.prepare("INSERT INTO requests VALUES(?,?,NULL,unixepoch())").run(id, binding);
    },
    lookup(id) {
      return db.prepare("SELECT binding,reply FROM requests WHERE id=?").get(id);
    },
    commit(id, reply) {
      db.prepare("UPDATE requests SET reply=? WHERE id=?").run(JSON.stringify(reply), id);
    },
    finish(job) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT OR REPLACE INTO outcomes VALUES(?,?,unixepoch())").run(
          job.id,
          JSON.stringify({ ...job, uncertain: undefined, actions: [] }),
        );
        db.prepare("DELETE FROM live_jobs WHERE id=?").run(job.id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    recent() {
      return db
        .prepare(
          "SELECT job FROM outcomes WHERE at>=unixepoch()-604800 ORDER BY at DESC,rowid DESC LIMIT 64",
        )
        .all()
        .map((r) => JSON.parse(r.job));
    },
    terminal(id) {
      return !!db.prepare("SELECT 1 FROM outcomes WHERE id=?").get(id);
    },
    close() {
      db.close();
    },
  };
}

export function createOrbitJobAdapter(
  token,
  { receiptFile = process.env.ORBIT_ADAPTER_RECEIPTS } = {},
) {
  if (typeof token !== "string" || !/^[a-zA-Z0-9._~-]{32,512}$/.test(token))
    throw Error("Use a separate private adapter token");
  const auth = Buffer.from("Bearer " + token);
  const journal = receiptFile ? openJournal(receiptFile) : null;
  const jobs = new Map();
  const missing = new Map((journal?.missing() ?? []).map((job) => [job.id, job]));
  const receipts = new Map();
  // Bind the ID before awaiting the provider. A concurrent request must
  // never use the same receipt for a different job or action.
  const dispatching = new Set();
  // The provider owns durable identity and must observe the actual job before
  // reattaching. A fresh lease prevents replay of a pre-restart confirmation.
  function register(controls = {}, detached = false, { label, parent, restored } = {}) {
    if (jobs.size + missing.size >= 64 && !missing.has(restored?.id))
      throw Error("At most 64 jobs per endpoint");
    const id = restored ? restored.id : randomUUID();
    const status = restored ? restored.status : "running";
    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_.:-]{1,100}$/.test(id) ||
      jobs.has(id) ||
      journal?.terminal(id) ||
      !["paused", "running"].includes(status)
    )
      throw Error("Expected a unique, observed live job");
    for (const name of [label, parent]) {
      if (
        name !== undefined &&
        (typeof name !== "string" || !/^[\p{L}\p{N} _-]{1,48}$/u.test(name) || !name.trim())
      )
        throw Error("Invalid job label");
    }
    if (parent && !label) throw Error("A reported child needs a label");
    const prior = missing.get(id);
    if (
      prior &&
      (prior.label !== label?.trim() ||
        prior.parent !== parent?.trim() ||
        Boolean(prior.detached) !== detached)
    )
      throw Error("Job identity changed");
    const row = {
      id,
      detached,
      label: label?.trim(),
      parent: parent?.trim(),
      lease: restored ? randomUUID() : undefined,
      revision: 1,
      status,
      controls,
      busy: false,
    };
    journal?.remember(view(row));
    missing.delete(id);
    jobs.set(id, row);
    return {
      id,
      // Publish changes made on another device or in the provider itself.
      // A fresh observation is required after a callback of uncertain outcome.
      unavailable() {
        if (row.busy || row.ended || row.uncertain) return;
        row.uncertain = true;
        row.revision++;
      },
      observe(status) {
        if (row.ended) return;
        if (status !== "running" && status !== "paused") throw Error("Invalid live state");
        if (row.status === status && !row.uncertain) return;
        row.status = status;
        row.uncertain = false;
        row.revision++;
        journal?.remember(view(row));
      },
      children(count) {
        if (!Number.isSafeInteger(count) || count < 0) throw Error("Invalid child count");
        const next = Math.min(31, count);
        if (!row.ended && next !== row.groupChildren) {
          row.groupChildren = next;
          if (!row.busy) row.revision++;
        }
      },
      progress(value) {
        if (!Number.isInteger(value) || value < 0 || value > 102) throw Error("Invalid progress");
        row.progress = value;
      },
      finish(status = "completed") {
        if (!["completed", "failed", "stopped"].includes(status)) throw Error("Invalid outcome");
        if (row.ended) return;
        row.status = status;
        row.revision++;
        row.ended = true;
        journal?.finish(view(row));
        setTimeout(() => jobs.delete(id), 30000).unref();
      },
    };
  }
  function view(row) {
    const actions =
      row.ended || row.uncertain || row.busy
        ? []
        : [row.status === "running" ? "pause" : "resume", "stop"].filter(
            (action) => typeof row.controls[action] === "function",
          );
    return {
      id: row.id,
      lease: row.lease,
      label: row.label,
      parent: row.parent,
      ...(row.detached ? { detached: true } : {}),
      revision: row.revision,
      status: row.status,
      actions,
      groupChildren: row.groupChildren,
      progress: row.progress,
      ...(row.uncertain || row.busy ? { uncertain: true } : {}),
    };
  }
  async function handle(input) {
    if (input.version !== 1) throw Error();
    if (input.op === "list") {
      const live = [...Array.from(jobs.values(), view), ...missing.values()];
      for (const job of journal?.recent() ?? [])
        if (live.length < 64 && !jobs.has(job.id)) live.push(job);
      return { version: 1, jobs: live };
    }
    const { id, revision, requestId, action } = input;
    if (
      input.op !== "control" ||
      typeof requestId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)
    )
      throw Error();
    const key = JSON.stringify([id, input.lease, revision, action]);
    const stored = journal?.lookup(requestId);
    if (stored) {
      if (stored.binding !== key || !stored.reply) throw Error();
      // A receipt confirms past execution. Never return stale live controls.
      const reply = JSON.parse(stored.reply);
      const job = reply.jobs[0];
      if (
        !["completed", "failed", "stopped"].includes(job.status) &&
        (jobs.get(id)?.lease !== job.lease ||
          jobs.get(id)?.revision !== job.revision ||
          jobs.get(id)?.uncertain ||
          jobs.get(id)?.busy)
      )
        throw Error();
      return reply;
    }
    const prior = receipts.get(requestId);
    if (prior) {
      if (prior.key !== key) throw Error();
      return prior.reply;
    }
    if (dispatching.has(requestId)) throw Error();
    const row = jobs.get(id);
    if (
      !row ||
      row.lease !== input.lease ||
      row.busy ||
      row.revision !== revision ||
      !view(row).actions.includes(action)
    )
      throw Error();
    journal?.reserve(requestId, key);
    dispatching.add(requestId);
    row.busy = true;
    try {
      // A callback must resolve only once the provider has confirmed the state.
      await row.controls[action]();
      if (!row.ended && row.revision === revision) {
        if (action === "stop") {
          row.ended = true;
          setTimeout(() => jobs.delete(id), 30000).unref();
        }
        row.status = { pause: "paused", resume: "running", stop: "stopped" }[action];
        row.revision++;
      }
      row.busy = false;
      const reply = { version: 1, jobs: [view(row)] };
      if (row.ended) journal?.finish(reply.jobs[0]);
      else journal?.remember(reply.jobs[0]);
      journal?.commit(requestId, reply);
      receipts.set(requestId, { key, reply });
      if (receipts.size > 512) receipts.delete(receipts.keys().next().value);
      return reply;
    } catch {
      // A callback can lose its reply after the owner changed state.
      if (!row.ended && row.revision === revision) {
        row.uncertain = true;
        row.revision++;
      }
      throw Error();
    } finally {
      dispatching.delete(requestId);
      row.busy = false;
    }
  }
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== auth.length || !timingSafeEqual(auth, supplied))
      return res.writeHead(403).end();
    if (req.method !== "POST" || req.url !== "/v1/jobs") return res.writeHead(404).end();
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) return res.writeHead(413).end();
      }
      const reply = await handle(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    } catch {
      res.writeHead(409).end();
    }
  });
  return {
    register: (controls, { label, parent } = {}) => register(controls, false, { label, parent }),
    // Only the local provider can reconcile an orphan. HTTP clients have no
    // endpoint to mint a new lease or assert that a job finished.
    unresolved: () => Array.from(missing.values(), (job) => ({ ...job, actions: [] })),
    settle(id, status) {
      const previous = missing.get(id);
      if (!previous || !["completed", "stopped", "failed"].includes(status))
        throw Error("Expected an unresolved job and a confirmed terminal state");
      journal.finish({ ...previous, status, revision: previous.revision + 1, lease: randomUUID() });
      missing.delete(id);
    },
    reattach: ({ id, status, label, parent }, controls) => {
      const previous = missing.get(id);
      return register(controls, Boolean(previous?.detached), {
        restored: { id, status },
        label: label ?? previous?.label,
        parent: parent ?? previous?.parent,
      });
    },
    spawnDetached: (file, args, options) => startDetached(register, file, args, options),
    listen: (port) => server.listen(port, "127.0.0.1"),
    close: () => server.close(() => journal?.close()),
  };
}
