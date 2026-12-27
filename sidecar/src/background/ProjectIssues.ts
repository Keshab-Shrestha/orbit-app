import { AuthEnvironmentMaintainScope } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { authenticateRawRouteWithScope } from "../http.ts";

const text = Schema.String.check(Schema.isMaxLength(4096));
const request = Schema.Struct({
  project: Schema.String.check(Schema.isMaxLength(128)),
  kind: Schema.Literals(["github", "linear", "jira"]),
  target: Schema.String.check(Schema.isMaxLength(145)),
  action: Schema.Literals([
    "connect",
    "disconnect",
    "list",
    "detail",
    "comment",
    "status",
    "labels",
    "assign",
  ]),
  token: Schema.optionalKey(text),
  email: Schema.optionalKey(text),
  id: Schema.optionalKey(text),
  value: Schema.optionalKey(text),
});
type Input = typeof request.Type;
type Connection = { token: string; email?: string | undefined; target: string };
type Row = {
  id: string;
  key: string;
  title: string;
  url: string;
  state: string;
  owner: string;
  labels: string[];
};
type Data = Record<string, unknown>;
const obj = (x: unknown): Data => (typeof x === "object" && x !== null ? (x as Data) : {});
const array = (x: unknown): Data[] => (Array.isArray(x) ? x.map(obj) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const names = (n: unknown) => array(obj(n).nodes).map((x) => str(x.name));
function plain(n: unknown): string {
  return str(obj(n).text) || array(obj(n).content).map(plain).join(" ");
}
const enabled =
  process.platform === "darwin" && process.env.ORBIT_MODE === "desktop" && !!process.env.ORBIT_HOME;
import { fetch as send } from "undici";
class Problem {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}
async function handle(x: Input) {
  const { kind, target, project, action } = x;
  const valid =
    kind === "github"
      ? /^[\w-]+\/[\w.-]+$/.test(target) && !target.endsWith("/.") && !target.endsWith("/..")
      : kind === "jira"
        ? /^[a-z0-9][a-z0-9-]{0,61}\/[A-Z][A-Z0-9_]{0,39}$/.test(target)
        : /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(target);
  if (!project || !valid) throw new Problem("Check the project or repository format.");
  const { AsyncEntry } = await import("@napi-rs/keyring");
  const entry = new AsyncEntry(
    "dev.orbit.app.issues",
    JSON.stringify([process.env.ORBIT_HOME, project, kind, target]),
  );
  if (action === "disconnect") {
    await entry.deleteCredential();
    return {};
  }
  const saved: Connection =
    action === "connect"
      ? { token: x.token?.trim() ?? "", email: x.email?.trim(), target }
      : JSON.parse((await entry.getPassword()) || "{}");
  if (saved.target !== target || !saved.token || (kind === "jira" && !saved.email))
    throw new Problem("Connect this project first.");
  const [site, code] = target.split("/");
  const base =
    kind === "github"
      ? "https://api.github.com/repos/" + target
      : kind === "jira"
        ? "https://" + site + ".atlassian.net/rest/api/3"
        : "https://api.linear.app/graphql";
  const auth =
    kind === "github"
      ? "Bearer " + saved.token
      : kind === "jira"
        ? "Basic " + Buffer.from(saved.email + ":" + saved.token).toString("base64")
        : saved.token;
  async function call(path: string, body?: unknown, method = body ? "POST" : "GET") {
    const res = await send(base + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(18000),
      headers: {
        Authorization: auth,
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "Orbit-Mac",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok)
      throw new Problem(
        "Tracker returned " + res.status + ". Check the connection, permissions and field values.",
      );
    if (res.status === 204) return {};
    return (await res.json()) as unknown;
  }
  async function graph(query: string, variables: Data) {
    const json = obj(await call("", { query, variables }));
    if (json.errors || !json.data)
      throw new Problem(
        "Linear could not resolve this team, issue or field. Check access and IDs.",
      );
    return obj(json.data);
  }
  const id = x.id ?? "",
    value = x.value?.trim() ?? "";
  const list = action === "connect" || action === "list";
  const detail = action === "detail";
  if (
    !list &&
    !(
      kind === "github"
        ? /^[1-9]\d*$/
        : kind === "jira"
          ? new RegExp("^" + code + "-[1-9][0-9]*$")
          : /^[a-f0-9-]{36}$/i
    ).test(id)
  )
    throw new Problem("Invalid issue.");
  if (!list && !detail && !value && action !== "labels" && action !== "assign")
    throw new Problem("Enter a value.");
  const labels = value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  let issues: Row[] = [],
    comments: string[] = [],
    description = "",
    states: { id: string; name: string }[] = [];
  if (kind === "github") {
    const path = "/issues/" + id;
    if (list) {
      issues = array(await call("/issues?state=all&sort=updated&per_page=100"))
        .filter((r) => !r.pull_request)
        .map((r) => ({
          id: String(r.number),
          key: "#" + r.number,
          title: str(r.title),
          url: "https://github.com/" + target + "/issues/" + r.number,
          state: str(r.state),
          owner: array(r.assignees)
            .map((o) => o.login)
            .join(", "),
          labels: array(r.labels).map((v) => str(v.name)),
        }));
    } else if (detail) {
      description = str(obj(await call(path)).body);
      comments = array(await call(path + "/comments?per_page=100")).map(
        (c) => str(obj(c.user).login) + " · " + str(c.body),
      );
      states = ["open", "closed"].map((name) => ({ name, id: name }));
    } else if (action === "comment") await call(path + "/comments", { body: value });
    else
      await call(
        path,
        action === "labels"
          ? { labels }
          : action === "assign"
            ? { assignees: labels }
            : { state: value },
        "PATCH",
      );
  } else if (kind === "jira") {
    const path = "/issue/" + id;
    if (list) {
      issues = array(
        obj(
          await call("/search/jql", {
            jql: "project = " + code + " ORDER BY updated DESC",
            maxResults: 100,
            fields: ["summary", "status", "assignee", "labels"],
          }),
        ).issues,
      ).map((r) => {
        const f = obj(r.fields);
        return {
          id: str(r.key),
          key: str(r.key),
          title: str(f.summary),
          url: "https://" + site + ".atlassian.net/browse/" + r.key,
          state: str(obj(f.status).name),
          owner: str(obj(f.assignee).displayName),
          labels: Array.isArray(f.labels) ? f.labels.map(str) : [],
        };
      });
    } else if (detail) {
      const f = obj(obj(await call(path + "?fields=description,comment")).fields);
      description = plain(f.description);
      comments = array(obj(f.comment).comments).map(
        (c) => str(obj(c.author).displayName) + " · " + plain(c.body),
      );
      states = array(obj(await call(path + "/transitions")).transitions).map((t) => ({
        id: str(t.id),
        name: str(t.name),
      }));
    } else if (action === "comment")
      await call(path + "/comment", {
        body: {
          type: "doc",
          version: 1,
          content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
        },
      });
    else if (action === "status") await call(path + "/transitions", { transition: { id: value } });
    else if (action === "assign")
      await call(path + "/assignee", { accountId: value || null }, "PUT");
    else await call(path, { fields: { labels } }, "PUT");
  } else {
    if (list) {
      const r = await graph(
        "query($key:String!){teams(filter:{key:{eq:$key}}){nodes{issues(first:100,orderBy:updatedAt){nodes{id identifier title url state{name} assignee{name} labels{nodes{name}}}}}}}",
        { key: target },
      );
      const team = array(obj(r.teams).nodes)[0];
      if (!team) throw new Problem("Linear team not found.");
      issues = array(obj(team.issues).nodes).map((i) => ({
        id: str(i.id),
        key: str(i.identifier),
        title: str(i.title),
        url: str(i.url),
        state: str(obj(i.state).name),
        owner: str(obj(i.assignee).name),
        labels: names(i.labels),
      }));
    } else {
      const i = obj(
        (
          await graph(
            "query($id:String!){issue(id:$id){description comments(first:100){nodes{body user{name}}} team{key states{nodes{id name}}}}}",
            { id },
          )
        ).issue,
      );
      if (obj(i.team).key !== target) throw new Problem("Issue moved to a different team.");
      if (detail) {
        description = str(i.description);
        comments = array(obj(i.comments).nodes).map(
          (c) => str(obj(c.user).name) + " · " + str(c.body),
        );
        states = array(obj(obj(i.team).states).nodes).map((t) => ({
          id: str(t.id),
          name: str(t.name),
        }));
      } else {
        const result =
          action === "comment"
            ? await graph(
                "mutation($input:CommentCreateInput!){commentCreate(input:$input){success}}",
                { input: { issueId: id, body: value } },
              )
            : await graph(
                "mutation($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){success}}",
                {
                  id,
                  input:
                    action === "status"
                      ? { stateId: value }
                      : action === "labels"
                        ? { labelIds: labels }
                        : { assigneeId: value || null },
                },
              );
        if (!obj(result.issueUpdate ?? result.commentCreate).success)
          throw new Problem("Linear did not confirm the change.");
      }
    }
  }
  if (action === "connect") await entry.setPassword(JSON.stringify(saved));
  return { issues, comments, description, states };
}
export const projectIssuesRoute = HttpRouter.add(
  "POST",
  "/api/rag/project-issues",
  Effect.gen(function* () {
    if (!enabled) return HttpServerResponse.empty({ status: 404 });
    yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true);
    const input = yield* HttpServerRequest.schemaBodyJson(request);
    const data = yield* Effect.promise(() =>
      handle(input).catch((e: unknown) => ({
        problem:
          e instanceof Problem
            ? e.message
            : "Request not confirmed. Check Keychain or refresh the tracker before retrying.",
      })),
    );
    return HttpServerResponse.jsonUnsafe(data, { headers: { "cache-control": "no-store" } });
  }),
);
