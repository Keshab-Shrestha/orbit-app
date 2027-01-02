import { ChevronDown, ExternalLink, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { StyledDiffCodeView } from "../../components/diffs/StyledDiffCodeView";
import { Button } from "../../components/ui/button";
import { useTheme } from "../../hooks/useTheme";
import { buildFileDiffContentVersion, buildFileDiffRenderKey, getRenderablePatch, resolveDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { readGitCommit, readGitFile, type GitCommit, type GitPatch, type GitState } from "./gitClient";
import { exact, type Run, type Selection } from "./GitList";

/** The changed lines, in color, in the same viewer as a pull request. */
function Patch({ patch, cut, empty }: GitPatch & { readonly empty: string }) {
  const { resolvedTheme } = useTheme();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const read = useMemo(() => getRenderablePatch(patch, "git-page"), [patch]);
  const note = cut && <p className="git-note">This is too long to show in full. Use the terminal in Workspace to see the rest.</p>;
  if (!read) return <p className="git-note git-middle">{empty}</p>;
  if (read.kind === "raw") return <>{note}<pre className="git-raw" tabIndex={0}>{read.text}</pre></>;
  const toggle = (id: string) => setClosed((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <>
      {note}
      <StyledDiffCodeView
        className="min-h-0 flex-1 overflow-auto"
        items={read.files.map((file) => {
          const id = buildFileDiffRenderKey(file);
          return { id, type: "diff" as const, fileDiff: file, annotations: [], collapsed: closed.has(id), version: buildFileDiffContentVersion(file) + (closed.has(id) ? 1 : 0) };
        })}
        options={{ diffStyle: "unified", lineDiffType: "none", overflow: "wrap", theme: resolveDiffThemeName(resolvedTheme), themeType: resolvedTheme, preferredHighlighter: PREFERRED_HIGHLIGHTER, stickyHeaders: true }}
        renderHeaderPrefix={(item) => (
          <button type="button" className="git-fold" aria-expanded={!item.collapsed} aria-label={item.collapsed ? "Show this file" : "Hide this file"} onClick={() => toggle(item.id)}><ChevronDown aria-hidden /></button>
        )}
      />
    </>
  );
}

type Shown = { readonly kind: "file"; readonly value: GitPatch } | { readonly kind: "commit"; readonly value: GitCommit } | { readonly kind: "error"; readonly text: string };

/** What the chosen row holds. It reads again when the state of git changes. */
export function GitDetail({ project, git, chosen, busy, run }: { readonly project: string; readonly git: GitState; readonly chosen: Selection | null; readonly busy: boolean; readonly run: Run }) {
  const key = !chosen ? "" : chosen.kind === "commit" ? `commit:${chosen.id}` : `file:${chosen.staged}:${chosen.path}`;
  const [shown, setShown] = useState<{ readonly key: string; readonly row: Shown } | null>(null);
  useEffect(() => {
    if (!chosen) return;
    let live = true;
    const job: Promise<Shown> = chosen.kind === "commit"
      ? readGitCommit(project, chosen.id).then((value) => ({ kind: "commit", value }))
      : readGitFile(project, chosen.path, chosen.staged).then((value) => ({ kind: "file", value }));
    void job.catch((cause: unknown): Shown => ({ kind: "error", text: cause instanceof Error ? cause.message : "Git is not available." }))
      .then((row) => { if (live) setShown({ key, row }); });
    return () => { live = false; };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` holds every part of `chosen`, which is a new object on each render
  }, [project, key, git]);

  if (!chosen) return <p className="git-note git-middle">Choose a row on the left to see what changed.</p>;
  const row = shown?.key === key ? shown.row : null;
  if (!row) return <p className="git-note git-middle" role="status">Reading…</p>;
  if (row.kind === "error") return <p className="git-note git-middle" role="alert">{row.text}</p>;
  if (row.kind === "file") {
    const clash = chosen.kind === "file" && !chosen.staged && !!git.doing && git.files.some((file) => file.path === chosen.path && file.work === "U") ? chosen.path : null;
    // A rebase puts your commits on top of theirs, so git swaps the two names.
    const mine = git.doing === "rebase" ? "--theirs" : "--ours";
    const keep = (side: string) => void run(["restore", side, "--", exact(clash!)], ["add", "--", exact(clash!)]);
    return (
      <>
        {clash && (
          <header className="git-about">
            <div>
              <h2>Two versions of this file</h2>
              <p>Keep one of them, or edit the file yourself and then press + on it.</p>
            </div>
            <div>
              <Button size="sm" shape="capsule" variant="subtle" disabled={busy} onClick={() => keep(mine)}>Keep mine</Button>
              <Button size="sm" shape="capsule" variant="subtle" disabled={busy} onClick={() => keep(mine === "--ours" ? "--theirs" : "--ours")}>Keep theirs</Button>
            </div>
          </header>
        )}
        <Patch key={key} {...row.value} empty="Git has no lines to show for this file. It can be a picture, an empty file or a change of its settings." />
      </>
    );
  }

  const commit = row.value;
  const at = git.commits.findIndex((other) => commit.id.startsWith(other.id));
  const isOpen = !!git.commits[at]?.unsent;
  const isLast = at === 0 && commit.parents > 0 && !git.doing && !git.inside;
  return (
    <>
      <header className="git-about">
        <div>
          <h2>{commit.title}</h2>
          <p>{commit.by} · {new Date(commit.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · <code>{commit.id.slice(0, 7)}</code>{isOpen && <em data-new="">Not pushed</em>}</p>
        </div>
        <div>
          {isOpen && isLast && <Button size="sm" shape="capsule" variant="subtle" disabled={busy} title="Take this commit back. Your changes stay in the files." onClick={() => void run(["reset", "--soft", "HEAD~1"])}><Undo2 aria-hidden />Undo commit</Button>}
          {!isOpen && commit.parents === 1 && !git.doing && <Button size="sm" shape="capsule" variant="subtle" disabled={busy || git.changed > 0} title={git.changed ? "Commit your changes first" : "Make a new commit that takes this one back"} onClick={() => void run(["revert", "--no-edit", commit.id])}><RotateCcw aria-hidden />Revert</Button>}
          {git.github && !isOpen && git.upstream && <Button size="sm" shape="capsule" variant="ghost" render={<a href={`${git.github}/commit/${commit.id}`} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden />GitHub</Button>}
        </div>
        {commit.text && <pre>{commit.text}</pre>}
      </header>
      <Patch key={key} patch={commit.patch} cut={commit.cut} empty="This commit changes no files here." />
    </>
  );
}
