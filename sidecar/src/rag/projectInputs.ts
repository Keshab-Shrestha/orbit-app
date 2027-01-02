// @effect-diagnostics nodeBuiltinImport:off -- Normalize provider paths and fingerprint local evidence.
import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { realpath } from "node:fs/promises";
import { isCheckCommand, checkRecords } from "@orbit/shared/runEvidence";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { workspaceHold } from "../background/MacResources.ts";
import { permitted } from "../goals/ProjectFiles.ts";
import { projectMap } from "../goals/ProjectMap.ts";
import { checkoutInputs } from "../workspace/verification.ts";
import { sensitive } from "./continuity.ts";

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type Fact = { key: string; value: unknown; rank: number; version?: string; source?: string };
export type Scope = {
  thread: string;
  project: string;
  ordinal: number;
  run: string;
  root: string;
  query: string;
  team: boolean;
  resume: boolean;
  receiver: string;
  native: boolean;
  budget: Effect.Effect<number>;
  handoff: boolean;
  reset: boolean;
};
type Event = {
  id: string;
  run: string;
  kind: string;
  state: string;
  command: string | null;
  exitCode: number | null;
  failed: number | null;
  before: string | null;
  after: string | null;
  changed: string | null;
  file: string | null;
  date: string;
  status: string;
};

const codePath = (p: string) =>
  /\.(?:[cm]?[jt]sx?|svelte|vue|css|scss|rs|swift|go|py|java|kt|rb|c|h|cpp|hpp|sh|sql)$|(?:^|\/)(?:package\.json|pyproject\.toml|cargo\.toml|go\.mod|tsconfig(?:\.[^/]+)?\.json)$/i.test(
    p,
  );

export const allowedPath = (p: string) =>
  permitted(p) &&
  !sensitive(p) &&
  !/(?:^|\/)(?:private|secrets?|credentials?|passwords?|tokens?|keys?|orbit(?=\/)|claude(?=\/)|codex(?=\/)|notes?)(?:\/|[._-]|$)/i.test(
    p,
  ) &&
  !/\.(?:sqlite3?|db|log|bak|pfx|env|pem|kdbx)$/i.test(p);

function relativePath(root: string, name: string) {
  if (!name || name.includes("\0")) return "";
  const p = relative(root, resolve(root, name));
  return allowedPath(p) ? p : "";
}

const rowsFor = Effect.fn("context.events")(function* (
  db: SqlClient.SqlClient,
  scope: Scope,
  start: number,
) {
  return yield* db<Event>`SELECT i.turn_item_id id,i.run_id run,i.type kind,i.status state,i.updated_at date,r.status status,
      CASE WHEN i.type='command_execution' AND length(json_extract(i.payload_json,'$.input'))<=512
        THEN json_extract(i.payload_json,'$.input') END command,
      json_extract(i.payload_json,'$.exitCode') exitCode,json_extract(i.payload_json,'$.outputIndicatesFailure') failed,
      json_extract(i.payload_json,'$.verification.input') before,json_extract(i.payload_json,'$.verification.result') after,
      CASE WHEN i.type='file_change' THEN (SELECT json_group_array(json_extract(j.value,'$.path'))
        FROM json_each(i.payload_json,'$.changes') j WHERE j.key<24) END changed,
      json_extract(i.payload_json,'$.fileName') file
    FROM orchestration_v2_projection_turn_items i JOIN orchestration_v2_projection_runs r
      ON r.thread_id=i.thread_id AND r.run_id=i.run_id
    WHERE i.thread_id=${scope.thread} AND r.ordinal>=${start} AND r.ordinal<${scope.ordinal} AND r.status<>'rolled_back'
      AND (i.type='file_change' OR (i.type='command_execution' AND i.parent_item_id IS NULL))
    ORDER BY r.ordinal DESC,i.ordinal DESC,i.turn_item_id DESC LIMIT 128`;
});

function changes(events: readonly Event[], root: string) {
  const paths = new Map<string, Event>();
  for (const event of events) {
    if (event.kind !== "file_change") continue;
    const changed: unknown = JSON.parse(event.changed ?? "[]");
    const files = Array.isArray(changed) && changed.length ? changed : [event.file];
    for (const name of files) {
      const path = typeof name === "string" ? relativePath(root, name) : "";
      if (path && !paths.has(path)) paths.set(path, event);
    }
  }
  return paths;
}

function latestChecks(
  events: readonly Event[],
  revision: string | null,
  required: readonly string[],
) {
  const last = events.find((e) => e.command && isCheckCommand(e.command));
  if (!last && !required.length) return [];
  const entries = events
    .slice()
    .reverse()
    .map((e, position) => ({
      position,
      item: {
        id: e.id,
        runId: e.run,
        type: e.kind,
        status: e.state,
        input: e.command,
        exitCode: e.exitCode,
        outputIndicatesFailure: e.failed === 1,
        verification: e.before || e.after ? { input: e.before, result: e.after } : undefined,
      },
    }));
  const checks = checkRecords(entries, { required, currentRevision: revision });
  const records = new Map(checks.map((r) => [r.id, r]));
  const facts: Fact[] = [];
  for (const r of [...records.values()].sort((a, b) => b.position - a.position)) {
    const event = events.find((e) => e.id === r.itemId);
    const passed = r.result === "passed";
    const result = passed && (!revision || event?.status !== "completed") ? "unknown" : r.result;
    const command =
      !sensitive(r.command) &&
      !/\/Users\/|[;&|$\x60\n<>=]|https?:|--(?:token|key|auth|pass|secret)|\b[A-Za-z0-9_-]{40,}/i.test(
        r.command,
      )
        ? r.command.slice(0, 140)
        : "local check";
    facts.push({
      key: "check:" + r.id,
      rank: passed ? 68 : 99,
      value: { command, result, required: r.required, at: event?.date },
      source: r.itemId ?? "assignment",
    });
  }
  return facts;
}

const safeRoot = async (root: string) => {
  const cwd = await realpath(root);
  return (
    isAbsolute(cwd) && dirname(cwd) !== cwd &&
    !["/Users", "/home", "/Volumes", homedir()].includes(cwd) &&
    !/^\/Volumes\/[^/]+$/.test(cwd) &&
    !(await workspaceHold(root, false))
  );
};

export const projectInputs = Effect.fn("context.inputs")(function* (
  db: SqlClient.SqlClient,
  scope: Scope,
  start: number,
  required: readonly string[],
  declared: readonly string[],
  shared: boolean,
) {
  const events = yield* rowsFor(db, scope, start);
  const verify = events.some((e) => e.before || e.after);
  if (!shared && !verify) return { stamp: "", facts: [] as Fact[] };
  const live = yield* Effect.promise(async () =>
    (await safeRoot(scope.root)) ? checkoutInputs(scope.root, verify, shared) : null,
  );
  const facts = latestChecks(events, live?.revision ?? null, required);
  if (!shared) return { stamp: live?.stamp ?? "", facts, revision: live?.revision };
  if (!live)
    return {
      stamp: "",
      facts: [
        ...facts,
        {
          key: "checkout",
          rank: 110,
          value: "Workspace unavailable. Recheck inputs and earlier results.",
        },
      ],
    };
  const observed = changes(events, scope.root);
  const changed = live.changes.filter((c) => allowedPath(c.path));
  const visible = new Set(live.paths.filter(allowedPath));
  const code = new Set([...visible].filter(codePath));
  const mentions = (scope.query.match(/[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]{1,12}\b/g) ?? [])
    .map((p) => relativePath(scope.root, p))
    .filter((p) => visible.has(p));
  const targets = [
    ...new Set([
      ...mentions,
      ...declared.map((p) => relativePath(scope.root, p)),
      ...observed.keys(),
    ]),
  ].filter(Boolean);
  const dirty = new Map(
    changed
      .filter((c) => targets.includes(c.path) || (!scope.team && codePath(c.path)))
      .map((c) => [c.path, c.state]),
  );
  const files = [...new Set([...targets, ...dirty.keys()])];
  const seeds = (targets.length ? targets : files).filter((p) => code.has(p)).slice(0, 12);
  const map = seeds.length
    ? yield* Effect.promise(() => projectMap(scope.root, { seeds, names: code }))
    : null;
  if (map && map.stamp !== live.stamp)
    return {
      stamp: "",
      facts: [{ key: "checkout", rank: 110, value: "Checkout moved. Earlier checks are stale." }],
    };
  const base =
    live.head && /^[a-f0-9]{40,64}$/.test(live.head) ? live.head.slice(0, 12) : undefined;
  facts.push({
    key: "checkout",
    rank: 110,
    version: digest([live.stamp, live.head, live.branch]),
    value: {
      workspace: live.stamp.slice(0, 10),
      branch: sensitive(live.branch) ? "withheld" : live.branch.slice(0, 120) || undefined,
      commit: base,
      edited: dirty.size,
      partial:
        events.length === 128 ||
        files.length > seeds.length ||
        !!map?.partial ||
        !!map?.incomplete.size,
    },
  });
  for (const path of [...new Set([...files.slice(0, 18), ...(map?.names ?? [])])]) {
    const entry = map?.entries.get(path);
    const event = observed.get(path);
    const dependencies = (map?.forward.get(path) ?? []).flatMap((r) =>
      map?.entries.has(r.path) ? [r.path] : [],
    );
    const state =
      dirty.get(path) ??
      (entry ? "present" : visible.has(path) ? "unmapped" : "missing or unavailable");
    const value = {
      path,
      state,
      revision: entry?.digest.replace(/^metadata:/, "").slice(0, 12),
      event: event?.state,
      symbols: entry?.symbols?.slice(0, 6),
      imports: dependencies.length ? [...new Set(dependencies)].slice(0, 5) : undefined,
    };
    facts.push({
      key: "file:" + path,
      value,
      rank: mentions.includes(path) ? 90 : event ? 85 : dirty.has(path) ? 77 : 62,
      version: digest([value, entry?.digest, dependencies.map((p) => map?.entries.get(p)?.digest)]),
      source: event?.id ?? "checkout",
    });
  }
  return { stamp: live.stamp, facts, revision: live.revision };
});
