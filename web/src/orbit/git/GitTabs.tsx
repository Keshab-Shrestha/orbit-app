import { useNavigate } from "@tanstack/react-router";

import { readPullRequestListPreferences } from "../../components/pullRequest/pullRequestListPreferences";
import { usePullRequestsSupported } from "../../state/environments";
import { FilterPillGroup } from "../../synara/FilterPillGroup";

export type GitView = "changes" | "history" | "pulls";
const VIEWS: ReadonlyArray<{ readonly value: GitView; readonly label: string }> = [
  { value: "changes", label: "Changes" },
  { value: "history", label: "History" },
  { value: "pulls", label: "Pull requests" },
];

/** The parts of Git: the changes and the history of one project, and the pull requests of every project. */
export function GitTabs({ view, project }: { readonly view: GitView; readonly project?: string | undefined }) {
  const navigate = useNavigate();
  const pulls = usePullRequestsSupported();
  return (
    <FilterPillGroup ariaLabel="Git views" options={pulls ? VIEWS : VIEWS.slice(0, 2)} value={view} onChange={(next) => {
      if (next === view) return;
      if (next === "pulls") void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
      else void navigate({ to: "/git", search: { ...(project ? { project } : {}), ...(next === "history" ? { view: next } : {}) } });
    }} />
  );
}
