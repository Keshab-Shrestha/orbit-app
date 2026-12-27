// One authority per team. Serve only on loopback, behind a private HTTPS proxy.
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [op, dir, ...args] = process.argv.slice(2);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const safe = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const write = (name, data) =>
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2), { mode: 0o600, flag: "wx" });
process.umask(0o077);
if (op === "init") {
  const [endpoint, ...names] = args;
  const url = new URL(endpoint);
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.pathname !== "/v1/slots" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !names.length ||
    names.length > 64 ||
    !names.every(safe) ||
    new Set(names).size !== names.length
  )
    throw Error("Expected a private HTTPS /v1/slots URL and distinct coordinator names.");
  mkdirSync(dir, { mode: 0o700 });
  const fleet = randomUUID();
  const members = names.map((name) => {
    const token = randomBytes(32).toString("hex");
    write(name + ".fleet.json", { endpoint, token, fleet });
    return { name, digest: hash(token) };
  });
  write("authority.json", { fleet, members });
  const db = new DatabaseSync(join(dir, "slots.sqlite"));
  db.exec(`CREATE TABLE members(name TEXT PRIMARY KEY, profile TEXT UNIQUE, serial INTEGER DEFAULT 0, used INTEGER DEFAULT 0);
           CREATE TABLE claims(id TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL);
           CREATE TABLE identity(fleet TEXT NOT NULL);`);
  db.prepare("INSERT INTO identity VALUES (?)").run(fleet);
  for (const { name } of members) db.prepare("INSERT INTO members(name) VALUES (?)").run(name);
  db.close();
  console.log("Created private enrollment files for", names.join(", "));
} else if (op === "serve") {
  const { fleet, members } = JSON.parse(readFileSync(join(dir, "authority.json"), "utf8"));
  const db = new DatabaseSync(join(dir, "slots.sqlite"));
  if (db.prepare("SELECT fleet FROM identity").get()?.fleet !== fleet)
    throw Error("Wrong fleet database");
  db.exec(
    "CREATE TABLE IF NOT EXISTS contacts (name TEXT PRIMARY KEY, last_seen INTEGER NOT NULL)",
  );
  const field = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
  function update(name, body) {
    const { profile, serial, used, claim } = body;
    if (
      body.fleet !== fleet ||
      !safe(profile) ||
      !Number.isSafeInteger(serial) ||
      serial < 1 ||
      !Number.isSafeInteger(used) ||
      used < 0 ||
      (claim && (!field(claim.id) || !field(claim.binding)))
    )
      throw Error("Invalid snapshot");
    db.exec("BEGIN IMMEDIATE");
    try {
      const owner = db.prepare("SELECT * FROM members WHERE name=?").get(name);
      if (!owner || (owner.profile && profile !== owner.profile) || serial <= owner.serial)
        throw Error("Stale coordinator");
      // Only this member can release its slots. Silence never expires a reservation.
      db.prepare("UPDATE members SET serial=?,profile=?,used=? WHERE name=?").run(
        serial,
        profile,
        used,
        name,
      );
      const { total, unseen } = db
        .prepare("SELECT SUM(used) total,SUM(profile IS NULL) unseen FROM members")
        .get();
      let status = unseen ? "enrolling" : "ready";
      if (claim && !unseen) {
        const prior = db.prepare("SELECT * FROM claims WHERE id=?").get(claim.id);
        if (prior && (prior.owner !== name || prior.binding !== claim.binding)) status = "conflict";
        else if (total >= 4) status = "full";
        else {
          db.prepare("INSERT OR IGNORE INTO claims VALUES (?,?,?)").run(
            claim.id,
            name,
            claim.binding,
          );
          db.prepare("UPDATE members SET used=used+1 WHERE name=?").run(name);
          status = "granted";
        }
      }
      db.prepare("INSERT OR REPLACE INTO contacts VALUES (?,unixepoch())").run(name);
      const coordinators = db
        .prepare(`SELECT name,used,MAX(0,unixepoch()-last_seen) AS age
        FROM members LEFT JOIN contacts USING(name) ORDER BY name`)
        .all();
      db.exec("COMMIT");
      return { fleet, serial, status, coordinators, total: total + Number(status === "granted") };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const server = createServer({ requestTimeout: 5000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST" || req.url !== "/v1/slots") return res.writeHead(404).end();
    const digest = hash(req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? "");
    const member = members.find((m) => m.digest === digest);
    if (!member) return res.writeHead(403).end();
    try {
      let body = "";
      for await (const part of req) {
        body += part;
        if (body.length > 2048) return res.writeHead(413).end();
      }
      const result = update(member.name, JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch {
      res.writeHead(409).end();
    }
  });
  server.listen(Number(args[0] ?? 7543), "127.0.0.1", () =>
    console.log("Fleet listening on loopback", server.address().port),
  );
} else throw Error("Use init DIRECTORY URL NAME... or serve DIRECTORY [PORT]");
