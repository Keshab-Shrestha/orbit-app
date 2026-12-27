import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { digest } from "../rag/projectInputs.ts";
import { computerRoute, parseTask } from "./ComputerTask.ts";
import type { PlannerUsage } from "../provider/ComputerPlanner.ts";

type Db = SqlClient.SqlClient;
type Method = "native" | "mcp" | "standard" | "direct" | "planner";
export type Decision = { method: Method; note: string; tools: string[]; narrow: boolean };

export function readRoute(text: string): Decision | null {
  if (text.length > 250 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const words = text.replace(/^(?:please |can you |could you )/iu, "").replace(/[?.]$/u, "");
  const list = /^(?:show|list)(?: me)?(?: all)?(?: my| the)? orbit (projects|agents)$/iu.exec(
    words,
  );
  if (list) {
    const name = list[1]!.toLowerCase() === "projects" ? "orbit_project_list" : "agent";
    return {
      method: "mcp",
      tools: [name],
      narrow: true,
      note:
        "Use the authorized Orbit " +
        name +
        " tool" +
        (name === "agent" ? " with action list" : "") +
        " for this read-only list. Do not start an agent or control the screen. Report unavailable access.",
    };
  }
  if (
    /^(?:(?:show|check|read)(?: me)?(?: the)? (?:current )?(?:git status|git diff|git branch)|list (?:the )?files in (?:this project|the current folder))$/iu.test(
      words,
    )
  )
    return {
      method: "native",
      tools: [],
      narrow: true,
      note: "Use a read-only native workspace tool in this checkout. No desktop actions. Report unavailable access.",
    };
  return null;
}

export function selectRoute(
  text: string,
  planner: boolean,
  method?: "standard" | "planner" | "direct",
): Decision | null {
  const read = readRoute(text);
  if (read) return read;
  const task = planner && method !== "standard" ? parseTask(text) : null;
  const note =
    method === "standard" && parseTask(text)
      ? "Use authorized standard Orbit computer tools. Start once with the verbatim owner goal, click the named buttons in order and check for new visible proof. Stop on uncertainty. Never repeat an action."
      : computerRoute(text, !!task);
  if (!note) return null;
  return task
    ? {
        method: method === "planner" ? "planner" : "direct",
        tools: ["computer_task"],
        note,
        narrow: true,
      }
    : {
        method: "standard",
        tools: ["computer_start", "computer_do", "computer_halt"],
        note,
        narrow: false,
      };
}

const forced = process.env.ORBIT_COMPUTER_ROUTE;
const init = (db: Db) => db`CREATE TABLE IF NOT EXISTS mac_execution_routes(
 run TEXT PRIMARY KEY,thread TEXT NOT NULL,matched TEXT NOT NULL,chosen TEXT NOT NULL,
 created INTEGER NOT NULL,session TEXT,actual TEXT,verified INTEGER,reason TEXT,planner_model TEXT,
 planner_turns INTEGER,planner_input INTEGER,planner_output INTEGER,planner_read INTEGER,
 planner_write INTEGER,planner_usd REAL,finished INTEGER)`;

export const decideExecution = Effect.fn("routing.execution")(function* (
  db: Db,
  input: {
    run: string;
    thread: string;
    project: string;
    text: string;
    planner: boolean;
    plannerModel: string;
    model: string;
    instance: string;
    guard: boolean;
    fresh: boolean;
  },
) {
  yield* init(db);
  const task = parseTask(input.text);
  const matched = digest([
    input.project,
    input.instance,
    input.model,
    input.plannerModel,
    input.guard,
    input.fresh,
    task ?? input.text,
  ]);
  let method: "direct" | "planner" | "standard" | undefined;
  if (task && input.planner) {
    if (forced === "planner" || forced === "standard" || forced === "direct") method = forced;
    else {
      const recent = yield* db<{
        actual: string;
        verified: number;
      }>`SELECT actual,verified FROM mac_execution_routes
        WHERE matched=${matched} AND finished IS NOT NULL AND actual IN ('direct','planner')
        ORDER BY finished DESC,rowid DESC LIMIT 12`;
      const regressed = (key: string) => {
        const samples = recent.filter((r) => r.actual === key).slice(0, 4);
        return samples.length >= 3 && samples.filter((r) => !r.verified).length >= 2;
      };
      if (regressed("direct")) method = regressed("planner") ? "standard" : "planner";
    }
  }
  const route = selectRoute(input.text, input.planner, method);
  if (!route) return null;
  yield* db`CREATE INDEX IF NOT EXISTS mac_execution_matches ON mac_execution_routes(matched,finished)`;
  yield* db`CREATE UNIQUE INDEX IF NOT EXISTS mac_execution_session ON mac_execution_routes(session) WHERE session IS NOT NULL`;
  yield* db`DELETE FROM mac_execution_routes WHERE created<unixepoch()-2592000`;
  yield* db`INSERT OR IGNORE INTO mac_execution_routes(run,thread,matched,chosen,created)
    VALUES(${input.run},${input.thread},${matched},${route.method},unixepoch())`;
  return route;
});

export const claimComputer = Effect.fn("routing.claim")(function* (
  db: Db,
  run: string,
  thread: string,
  session: string,
) {
  const [claim] = yield* db<{ chosen: string }>`UPDATE mac_execution_routes SET session=${session}
    WHERE run=${run} AND thread=${thread} AND session IS NULL AND chosen IN ('direct','planner')
    RETURNING chosen`;
  return claim?.chosen;
});

export const standardSession = Effect.fn("routing.standard")(function* (
  db: Db,
  run: string,
  thread: string,
  session: string,
) {
  const [row] =
    yield* db`UPDATE mac_execution_routes SET session=${session},actual='standard',planner_turns=0,
    planner_input=0,planner_output=0,planner_read=0,planner_write=0,planner_usd=0
    WHERE run=${run} AND thread=${thread} AND session IS NULL AND chosen IN ('standard','direct','planner')
    RETURNING run`;
  return !!row;
});

export const computerChoice = Effect.fn("routing.choice")(function* (
  db: Db,
  run: string,
  thread: string,
) {
  const [row] = yield* db<{
    chosen: string;
    session: string | null;
    actual: string | null;
  }>`SELECT chosen,session,actual FROM mac_execution_routes
    WHERE run=${run} AND thread=${thread}`;
  return row;
});
export const finishComputer = Effect.fn("routing.finish")(function* (
  db: Db,
  session: string,
  model: string,
  usage: PlannerUsage,
  text: string,
) {
  const verified = text === "verified";
  const reason = verified
    ? "verified"
    : text.includes("ambiguous")
      ? "ambiguous"
      : text.includes("pre-existing")
        ? "initial evidence"
        : text.includes("unverified")
          ? "unverified"
          : text.includes("guard")
            ? "guard"
            : "stopped";
  yield* db`UPDATE mac_execution_routes SET actual=CASE WHEN ${usage.turns}>0 THEN 'planner' ELSE coalesce(actual,chosen) END,verified=${Number(verified)},
    reason=${reason},planner_model=${usage.turns ? model : null},planner_turns=${usage.turns},
    planner_input=${usage.input},planner_output=${usage.output},planner_read=${usage.read},planner_write=${usage.write},
    planner_usd=${usage.usd},finished=unixepoch() WHERE session=${session} AND finished IS NULL`;
});

const requests = new Map<string, readonly string[]>();
export function prepareTools(session: string, tools: readonly string[]) {
  if (!requests.has(session) && !tools.length) return;
  if (requests.size >= 256) requests.delete(requests.keys().next().value!);
  requests.set(session, Array.from(new Set([...(requests.get(session) ?? []), ...tools])).sort());
}
export const requestedTool = (session: string, name: string) =>
  requests.get(session)?.includes(name) === true;

export const contextNotes = (...parts: string[]) =>
  [...new Set(parts.filter(Boolean))].join("\n\n");
