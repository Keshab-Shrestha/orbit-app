import { AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope } from "@orbit/contracts";
import { isCheckCommand } from "@orbit/shared/runEvidence";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { macResources } from "../background/MacResources.ts";
import { eligible, memberKey, roster, type DB } from "./OperationStore.ts";
import {
  botList,
  cases,
  initBots,
  intake,
  projects,
  saveBot,
  saveCase,
  type SavedBot,
} from "./BotStore.ts";
import { attemptIO, refreshPR, scan } from "./BotRunner.ts";
import { BotProblem, explain, identify, inspect, preview, publish, readIssue } from "./BotGit.ts";

const text = (n: number) => Schema.String.check(Schema.isMaxLength(n));
const request = Schema.Struct({
  action: Schema.Literals([
    "list",
    "save",
    "pause",
    "resume",
    "enable",
    "disable",
    "scan",
    "intake",
    "refresh",
    "start",
    "fix",
    "revise",
    "retry",
    "close",
    "preview",
    "publish",
    "watch",
    "regression",
  ]),
  bot: Schema.optionalKey(text(64)),
  version: Schema.optionalKey(Schema.Int),
  id: Schema.optionalKey(text(64)),
  revision: Schema.optionalKey(Schema.Int),
  config: Schema.optionalKey(
    Schema.Struct({
      name: text(80),
      project: text(160),
      worker: text(120),
      reviewer: text(120),
      check: text(400),
      extra: text(400),
      label: text(80),
    }),
  ),
  issue: Schema.optionalKey(Schema.Int),
  title: Schema.optionalKey(text(250)),
  body: Schema.optionalKey(text(6000)),
  expectation: Schema.optionalKey(text(2000)),
  sha: Schema.optionalKey(text(64)),
});
const reply = (data: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(data, { status, headers: { "cache-control": "no-store" } });
const reject = (message: string) => reply({ error: message }, 409);
export const handle = Effect.fn("bots.manage")(function* (
  db: DB,
  input: typeof request.Type,
  now: number,
) {
  yield* initBots(db);
  const bots = yield* botList(db);
  const all = yield* cases(db);
  const visible = yield* projects(db);
  const bot = bots.find((b) => b.id === input.bot);
  const { action, config } = input;
  if (action === "list") {
    const team = yield* attemptIO(async () => roster());
    return reply({
      bots: bots.map(({ workerKey, reviewerKey, ...publicBot }) => publicBot),
      cases: all,
      projects: visible.map(({ id, name }) => ({ id, name })),
      agents: team
        .filter((m) => eligible(m, true))
        .map((m) => ({ id: m.id, name: m.name, review: eligible(m, false) })),
    });
  }
  if (input.bot && (!bot || bot.version !== input.version))
    return reject("Bot changed. Refresh and try again.");
  if (action === "save" && config) {
    const project = visible.find((p) => p.id === config.project);
    if (
      !project ||
      !config.name.trim() ||
      !isCheckCommand(config.check) ||
      (config.extra && !isCheckCommand(config.extra))
    )
      return reject(
        "Choose a project, a name and a supported test command such as npm test or cargo test.",
      );
    if (
      bot &&
      (config.project !== bot.project ||
        all.some((r) => r.bot === bot.id && !["intake", "closed"].includes(r.status)))
    )
      return reject(
        "Finish open runs before changing the playbook. Each bot belongs to one project.",
      );
    const members = yield* attemptIO(async () => roster());
    const worker = members.find((m) => m.id === config.worker);
    const reviewer = members.find((m) => m.id === config.reviewer);
    if (
      !worker ||
      !reviewer ||
      !eligible(worker, true) ||
      !eligible(reviewer, false) ||
      worker.id === reviewer.id
    )
      return reject("Choose a separate available reviewer without browser or folder grants.");
    const origin = yield* attemptIO(() => identify(project.root));
    if (bot && (bot.repo !== origin.repo || bot.root !== project.root || bot.base !== origin.base))
      return reject("Restore the original branch and repository before editing.");
    const next: SavedBot = {
      ...config,
      name: config.name.trim(),
      check: config.check.trim(),
      extra: config.extra.trim(),
      label: config.label.trim(),
      workerKey: memberKey(worker),
      reviewerKey: memberKey(reviewer),
      id: bot?.id ?? (yield* randomUuidV4),
      root: project.root,
      ...origin,
      version: bot?.version ?? 0,
      paused: bot?.paused ?? false,
      automatic: false,
      scanned: 0,
      notice: "Manual intake",
    };
    yield* saveBot(db, next, true);
    return reply({ bot: next.id });
  }
  if (!bot) return reject("Choose a saved bot.");
  if (action === "pause" || action === "disable") {
    if (action === "pause") bot.paused = true;
    else bot.automatic = false;
    yield* saveBot(db, bot);
    return reply({ ok: true });
  }
  if (!visible.some((p) => p.id === bot.project && p.root === bot.root))
    return reject("Restore the original project before continuing.");
  if (action === "resume") {
    bot.paused = false;
    yield* saveBot(db, bot);
    return reply({ ok: true });
  }
  if (bot.paused && !["close", "regression"].includes(action))
    return reject("Resume this bot first.");
  if (action === "enable" || action === "scan") {
    if (!bot.repo || !bot.label)
      return reject("Choose a GitHub repository and one exact issue label.");
    if (action === "enable") bot.automatic = true;
    yield* scan(db, bot, now);
    return reply({ message: bot.notice });
  }
  if (action === "intake") {
    const n = input.issue ?? 0;
    if (n < 0 || !Number.isSafeInteger(n) || (!n && (!input.title?.trim() || !input.body?.trim())))
      return reject("Enter a GitHub issue number or a local title and observed behavior.");
    const issue = n
      ? yield* attemptIO(() => readIssue(bot, n))
      : { number: 0, title: input.title!.trim(), body: input.body!.trim(), link: "", owner: "" };
    const linked = yield* intake(db, bot, issue, now);
    return reply({
      ...linked,
      bot: all.find((r) => r.id === linked.id)?.bot ?? bot.id,
      message: linked.added
        ? "Report added. Review it before dispatch."
        : "Already tracked. Opened the original run.",
    });
  }
  const r = all.find((row) => row.id === input.id && row.bot === bot.id);
  if (!r || r.version !== input.revision) return reject("Run changed. Review the latest evidence.");
  if (action === "watch" && r.pr) {
    yield* refreshPR(db, bot, r, now);
    return reply({ ok: true });
  }
  if (action === "regression" && r.pr?.state === "merged") r.regression = !r.regression;
  else if (action === "close" && !["running", "publishing", "closed"].includes(r.status)) {
    r.status = "closed";
    r.note = "Stopped by owner. Existing worktrees and PRs are retained.";
  } else if (
    action === "refresh" &&
    r.issue.number &&
    !r.attempts.length &&
    ["intake", "blocked"].includes(r.status)
  ) {
    r.status = "intake";
    r.expectation = "";
    r.issue = yield* attemptIO(() => readIssue(bot, r.issue.number));
    r.note = r.issue.owner ? "Assigned to " + r.issue.owner : "Updated. Review before dispatch.";
  } else if (
    action === "start" &&
    r.status === "intake" &&
    !r.issue.owner &&
    input.expectation?.trim()
  ) {
    r.expectation = input.expectation.trim();
    r.status = "queued";
    r.note = "Queued for reproduction.";
  } else if (action === "fix" && r.status === "reproduced") {
    r.interventions++;
    r.status = "queued";
    r.note = "Owner confirmed the reproduction.";
  } else if (
    action === "revise" &&
    r.status === "blocked" &&
    r.next === "review" &&
    !r.reviewed &&
    !r.pr &&
    r.head
  ) {
    if ((yield* attemptIO(() => inspect(bot, r))) !== r.head)
      return reject("Restore the candidate before revising.");
    r.interventions++;
    r.status = "queued";
    r.next = "fix";
    r.note = "Revision authorized. Independent review required again.";
  } else if (action === "retry" && r.status === "blocked" && !r.pr) {
    r.interventions++;
    if (r.reviewed && r.reviewed === r.head) {
      r.status = "ready";
      r.note = "Review publication status before retrying.";
    } else {
      if (r.path && r.next === "review" && (yield* attemptIO(() => inspect(bot, r))) !== r.head)
        return reject("Restore the exact candidate before retrying review.");
      r.status = "queued";
      r.note = "Retry requested by owner.";
    }
  } else if (
    r.status === "ready" &&
    (action === "preview" ||
      (action === "publish" && bot.repo && input.sha && input.sha === r.reviewed))
  ) {
    const current = yield* attemptIO(() => inspect(bot, r)).pipe(Effect.result);
    if (current._tag === "Failure" || current.success !== r.reviewed) {
      r.status = "blocked";
      delete r.reviewed;
      r.note =
        "Checkout changed. Restore the reviewed candidate before requesting independent review again.";
      yield* saveCase(db, r, now);
      return reject(r.note);
    }
    const diff = yield* attemptIO(() => preview(bot, r));
    if (action === "preview") return reply({ diff, sha: r.reviewed });
    r.status = "publishing";
    r.note = "Checking the remote and draft.";
    r.interventions++;
    yield* saveCase(db, r, now, bot.version);
    const result = yield* attemptIO(() => publish(bot, r)).pipe(Effect.result);
    if (result._tag === "Failure") {
      r.status = "blocked";
      r.note = explain(result.failure.cause) + " Check the remote before retrying.";
    } else {
      r.pr = result.success;
      r.status = "watching";
      r.note = "Watching PR checks. Merge remains with you.";
    }
  } else return reject("That action is unavailable. Refresh and check the current stage.");
  yield* saveCase(db, r, now, r.status === "queued" ? bot.version : undefined);
  return reply({ ok: true });
});
export const botRoute = HttpRouter.add(
  "POST",
  "/api/rag/bug-bots",
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(
      AuthEnvironmentMaintainScope,
      true,
      AuthOrchestrationOperateScope,
    );
    if (!macResources) return HttpServerResponse.empty({ status: 404 });
    const input = yield* HttpServerRequest.schemaBodyJson(request);
    const db = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    return yield* handle(db, input, now).pipe(
      Effect.catch((e) =>
        Effect.succeed(
          reject(
            e instanceof BotProblem
              ? e.message
              : e._tag === "BotIO"
                ? explain(e.cause)
                : "Could not update the bot store.",
          ),
        ),
      ),
    );
  }),
);
