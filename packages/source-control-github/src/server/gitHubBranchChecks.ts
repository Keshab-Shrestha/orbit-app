import { SourceControlProviderError, SourceControlProviderKind } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { GitHubRest, GitHubRestResponse } from "./GitHubRest.ts";
import { branchChecksFromContexts } from "./gitHubPullRequestJson.ts";

const decodeHead = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  object: Schema.Struct({ sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u)) }),
})));
const knownConclusions = new Set([
  "action_required", "cancelled", "failure", "neutral", "skipped", "startup_failure", "success", "timed_out",
]);
const runConclusion = (conclusion: string | null) =>
  conclusion === "stale" ? "cancelled" : conclusion && knownConclusions.has(conclusion) ? conclusion : "pending";
const checkName = Schema.String.check(Schema.isPattern(/\S/u));
const decodeRuns = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  check_runs: Schema.Array(Schema.Struct({
    name: checkName,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    details_url: Schema.NullOr(Schema.String),
    started_at: Schema.NullOr(Schema.String),
    completed_at: Schema.NullOr(Schema.String),
  })),
})));
const decodeStatuses = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  statuses: Schema.Array(Schema.Struct({
    context: checkName,
    state: Schema.String,
    description: Schema.NullOr(Schema.String),
    target_url: Schema.NullOr(Schema.String),
    updated_at: Schema.String,
  })),
})));

const readPages = Effect.fn("GitHubBranchChecks.readPages")(function* <A, E>(
  path: string,
  request: (path: string) => Effect.Effect<GitHubRestResponse, SourceControlProviderError>,
  decode: (body: string) => Effect.Effect<ReadonlyArray<A>, E>,
  incomplete: SourceControlProviderError,
) {
  const results: A[] = [];
  for (let page = 1; page <= 20; page++) {
    const answer = yield* request(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    results.push(...(yield* decode(answer.body)));
    if (!/rel="next"/u.test(answer.headers["link"] ?? "")) return results;
  }
  return yield* incomplete;
});

export const makeReadBranchChecks = (api: GitHubRest["Service"]) =>
  Effect.fn("GitHubSourceControlProvider.readBranchChecks")(function* (input: {
    readonly cwd: string;
    readonly host: string;
    readonly repository: string;
    readonly branch: string;
    readonly headOnly?: boolean;
  }) {
    const failure = (detail: string, cause?: unknown) => new SourceControlProviderError({
      provider: SourceControlProviderKind.make("github"), operation: "readBranchChecks",
      cwd: input.cwd, detail, cause,
    });
    const segments = input.repository.split("/");
    if (segments.length !== 2 || segments.some((part) => !/^[\w.-]+$/u.test(part) || part === "." || part === "..")) {
      return yield* failure("Invalid GitHub repository.");
    }
    const root = `repos/${segments.map(encodeURIComponent).join("/")}`;
    const request = (path: string) => api.rest({ host: input.host, operation: "readBranchChecks", path, allowReserve: false }).pipe(
      Effect.mapError((cause) => failure("GitHub could not read the published branch or its checks.", cause)),
      Effect.filterOrFail((answer) => answer.status === 200 && !answer.truncated,
        () => failure("GitHub returned an incomplete branch CI response.")),
    );
    const reference = `${root}/git/ref/heads/${input.branch.split("/").map(encodeURIComponent).join("/")}`;
    const readHead = request(reference).pipe(
      Effect.flatMap((answer) => decodeHead(answer.body)),
      Effect.mapError((cause) => failure("GitHub could not resolve the published branch.", cause)),
      Effect.map(({ object }) => object.sha),
    );
    const commit = yield* readHead;
    if (input.headOnly) return { commit, checks: [] };
    const commitPath = `${root}/commits/${commit}`;
    const incomplete = failure("GitHub returned too many checks to verify this commit.");
    const [runs, statuses] = yield* Effect.all([
      readPages(`${commitPath}/check-runs?filter=latest`, request,
        (body) => decodeRuns(body).pipe(Effect.map((value) => value.check_runs)), incomplete),
      readPages(`${commitPath}/status`, request,
        (body) => decodeStatuses(body).pipe(Effect.map((value) => value.statuses)), incomplete),
    ], { concurrency: 2 }).pipe(
      Effect.mapError((cause) => failure("GitHub could not read all CI checks for the commit.", cause)),
    );
    if ((yield* readHead) !== commit) return yield* failure("The published branch moved during the CI check.");
    return {
      commit,
      checks: branchChecksFromContexts([
        ...runs.map((run) => ({
          name: run.name, status: run.status,
          conclusion: runConclusion(run.conclusion),
          detailsUrl: run.details_url, startedAt: run.started_at, completedAt: run.completed_at,
        })),
        ...statuses.map((status) => ({
          context: status.context, state: ["success", "failure", "error"].includes(status.state) ? status.state : "pending",
          description: status.description,
          targetUrl: status.target_url, completedAt: status.updated_at,
        })),
      ]),
    };
  });
