import type { PullRequestDetail, ThreadPullRequestLink } from "@orbit/contracts";

export function failureArea(name: unknown) {
  const value = typeof name === "string" ? name.slice(0, 160) : "";
  if (/\b(?:lint|prettier|fmt|format|eslint|clippy)\b/i.test(value)) return "formatting";
  if (/\b(?:typecheck|tsc|type[ -]?check|compile|build)\b/i.test(value)) return "build";
  if (/\b(?:test|tests|e2e|vitest|unit|integration)\b/i.test(value)) return "tests";
  if (/\b(?:deploy|release|publish|sign|package|notarize)\b/i.test(value)) return "release";
  return "check";
}

type Proof = {
  at: number;
  sha: string;
  started: string;
  failed: number;
  area: ReturnType<typeof failureArea>;
};
const live = new Map<string, Proof>();
const key = (thread: string, link: { host: string; repository: string; number: number }) =>
  JSON.stringify([thread, link.host, link.repository, link.number]);

export function noteBuildRead(
  thread: string,
  link: ThreadPullRequestLink,
  detail: PullRequestDetail,
  at: number,
) {
  const id = key(thread, link);
  live.delete(id);
  if (
    !link.watch ||
    !detail.headSha ||
    detail.state !== "open" ||
    !detail.checks.length ||
    detail.checks.some((c) => c.placeholder)
  )
    return;
  const failed = detail.checks.filter((c) => c.status === "failure" || c.status === "cancelled");
  if (live.size >= 512) live.delete(live.keys().next().value!);
  live.set(id, {
    at,
    sha: detail.headSha,
    started: link.watch.startedAt,
    failed: failed.length,
    area: failureArea(failed[0]?.name),
  });
}

export function verifiedBuild(
  watch: {
    thread: string;
    host: string;
    repo: string;
    pr: number;
    sha: string;
    started: string;
    failed: number;
  },
  now: number,
) {
  const proof = live.get(
    key(watch.thread, { host: watch.host, repository: watch.repo, number: watch.pr }),
  );
  return proof &&
    proof.sha === watch.sha &&
    proof.started === watch.started &&
    proof.failed === watch.failed &&
    now >= proof.at &&
    now - proof.at < 15 * 60000
    ? proof
    : undefined;
}
