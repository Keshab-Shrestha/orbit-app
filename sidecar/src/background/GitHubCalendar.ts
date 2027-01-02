import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";
import { execute } from "./MacResources.ts";
import { desktopHost, programPath } from "../desktopHost.ts";

const query =
  "query { viewer { login contributionsCollection { contributionCalendar { totalContributions weeks { contributionDays { date contributionCount weekday } } } } } }";
const days = Schema.Array(
  Schema.Struct({ date: Schema.String, contributionCount: Schema.Int, weekday: Schema.Int }),
);
const viewer = Schema.Struct({
  login: Schema.String,
  contributionsCollection: Schema.Struct({
    contributionCalendar: Schema.Struct({
      totalContributions: Schema.Int,
      weeks: Schema.Array(Schema.Struct({ contributionDays: days })),
    }),
  }),
});
const parse = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({ viewer }) })),
);
async function loadCalendar() {
  const places = process.platform === "darwin" ? ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/opt/local/bin/gh"] : [programPath("gh")];
  for (const cmd of places) {
    try {
      const { stdout } = await execute(
        cmd,
        ["api", "--hostname", "github.com", "graphql", "-f", "query=" + query],
        { windowsHide: true, timeout: 12000, maxBuffer: 128000, encoding: "utf8" },
      );
      const user = parse(stdout).data.viewer;
      return { login: user.login, ...user.contributionsCollection.contributionCalendar };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  throw new Error("GitHub CLI unavailable");
}
export const githubCalendarRoute = HttpRouter.add(
  "POST",
  "/api/rag/github-calendar",
  Effect.andThen(
    authenticateRawRouteWithScope(AuthOrchestrationOperateScope, true),
    Effect.gen(function* () {
      if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
      const data = yield* Effect.tryPromise({
        try: loadCalendar,
        catch: () => "Calendar unavailable" as const,
      }).pipe(Effect.orElseSucceed(() => null));
      return data
        ? HttpServerResponse.jsonUnsafe(data, { headers: { "cache-control": "no-store" } })
        : HttpServerResponse.empty({ status: 503 });
    }),
  ),
);
