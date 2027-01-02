import { Archive, ArchiveRestore, Minus, Plus, Trash2, Undo2 } from "lucide-react";

import { Button } from "../../components/ui/button";
import type { GitFile, GitLines, GitState } from "./gitClient";

/** Runs the commands one after the other. It gives false when one of them fails or the owner stops it. */
export type Run = (...commands: ReadonlyArray<ReadonlyArray<string>>) => Promise<boolean>;
export type Selection = { readonly kind: "file"; readonly path: string; readonly staged: boolean } | { readonly kind: "commit"; readonly id: string };

const WORDS: Record<string, string> = { M: "Changed", A: "New", D: "Deleted", R: "Renamed", C: "Copied", T: "Changed", U: "Conflict", "?": "New" };
/** The paths of git start at the top of the repository, also when the project is a folder inside it. */
export const exact = (path: string) => `:(top,literal)${path}`;
export const pushArgs = (git: GitState) => git.upstream ? ["push"] : ["push", "-u", git.remotes.includes("origin") ? "origin" : git.remotes[0] ?? "origin", git.branch];

export const Lines = ({ lines }: { readonly lines: GitLines | undefined }) =>
  lines ? <span className="git-lines" aria-label={`${lines.plus} lines added, ${lines.minus} removed`}>{lines.plus > 0 && <b data-line="+">+{lines.plus}</b>}{lines.minus > 0 && <b data-line="-">−{lines.minus}</b>}</span> : null;

function FileRow({ file, staged, chosen, busy, run, onPick }: { readonly file: GitFile; readonly staged: boolean; readonly chosen: boolean; readonly busy: boolean; readonly run: Run; readonly onPick: () => void }) {
  const mark = staged ? file.staged : file.work;
  const path = file.path.replace(/\/$/, "");
  const cut = path.lastIndexOf("/") + 1;
  const folder = path.slice(0, Math.max(0, cut - 1));
  return (
    <li className="git-row" data-mark={mark}>
      <button type="button" aria-current={chosen || undefined} title={file.path} onClick={onPick}>
        <strong>{path.slice(cut)}{file.path.endsWith("/") ? "/" : ""}</strong>
        <small><em>{WORDS[mark] ?? mark}</em>{folder && <bdi>{folder}</bdi>}</small>
      </button>
      <Lines lines={staged ? file.stagedLines : file.workLines} />
      <span className="git-row-tools">
        {!staged && mark !== "U" && (
          <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={`Discard changes in ${file.path}`} title={mark === "?" ? "Delete this new file" : "Throw these changes away"}
            onClick={() => void run(mark === "?" ? ["clean", "-fd", "--", exact(file.path)] : ["restore", "--", exact(file.path)])}>{mark === "?" ? <Trash2 /> : <Undo2 />}</Button>
        )}
        <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={`${staged ? "Unstage" : "Stage"} ${file.path}`} title={staged ? "Take out of the next commit" : "Add to the next commit"}
          onClick={() => void run(staged ? ["reset", "-q", "--", exact(file.path)] : ["add", "--", exact(file.path)])}>{staged ? <Minus /> : <Plus />}</Button>
      </span>
    </li>
  );
}

type ListProps = { readonly git: GitState; readonly busy: boolean; readonly run: Run; readonly chosen: Selection | null; readonly pick: (next: Selection) => void };

export function ChangesList({ git, busy, run, chosen, pick, message, setMessage }: ListProps & { readonly message: string; readonly setMessage: (text: string) => void }) {
  const staged = git.files.filter((file) => file.staged);
  const waiting = git.files.filter((file) => file.work);
  const conflict = waiting.some((file) => file.work === "U");
  const text = message.trim();
  // A commit with an open conflict would save the conflict marks in the file.
  const canCommit = !!text && git.changed > 0 && !conflict && !busy;
  const canPush = git.remotes.length > 0 && !!git.branch;
  const all = staged.length === 0;
  // With nothing staged, a commit takes every change, as most people expect.
  const commit = async (push: boolean) => {
    const steps = [...(all ? [["add", "-A", "--", "."]] : []), ["commit", "-m", text]];
    if (!(await run(...steps))) return;
    setMessage("");
    if (push) await run(pushArgs(git));
  };
  const rows = (files: ReadonlyArray<GitFile>, isStaged: boolean) => (
    <ul>{files.map((file) => (
      <FileRow key={file.path} file={file} staged={isStaged} busy={busy} run={run} chosen={chosen?.kind === "file" && chosen.path === file.path && chosen.staged === isStaged}
        onPick={() => pick({ kind: "file", path: file.path, staged: isStaged })} />
    ))}</ul>
  );
  return (
    <>
      <div className="git-rows">
        {conflict && <p className="git-note" data-tone="warn">Two versions of a file do not fit together. Open the file, keep what you want, then press + on it.</p>}
        {git.doing && (
          <div className="git-doing">
            <span>Git is in the middle of a {git.doing}.</span>
            <Button size="xs" shape="capsule" disabled={busy || conflict} title={conflict ? "Solve the conflicts first" : undefined} onClick={() => void run([git.doing, "--continue"])}>Finish</Button>
            <Button size="xs" shape="capsule" variant="outline" disabled={busy} title="Go back to how it was before" onClick={() => void run([git.doing, "--abort"])}>Stop it</Button>
          </div>
        )}
        {staged.length > 0 && <section aria-label="In the next commit">
          <header><h2>In the next commit</h2><small>{staged.length}</small><Button size="xs" variant="ghost" disabled={busy} onClick={() => void run(["reset", "-q", "--", "."])}>Unstage all</Button></header>
          {rows(staged, true)}
        </section>}
        {waiting.length > 0 && <section aria-label={staged.length ? "Not in it yet" : "Changed files"}>
          <header>
            <h2>{staged.length ? "Not in it yet" : "Changed files"}</h2><small>{waiting.length}</small>
            {git.born && !git.doing && <Button size="icon-xs" variant="ghost" disabled={busy} aria-label="Put all changes aside" title="Put all changes aside for later" onClick={() => void run(["stash", "push", "-u"])}><Archive /></Button>}
            {!conflict && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void run(["add", "-A", "--", "."])}>Stage all</Button>}
          </header>
          {rows(waiting, false)}
        </section>}
        {git.files.length === 0 && <p className="git-note">Nothing to commit. Your files are the same as the last commit.</p>}
        {git.changed > git.files.length && <p className="git-note">And {git.changed - git.files.length} more.</p>}
        {git.stashes.length > 0 && <section aria-label="Put aside">
          <header><h2>Put aside</h2><small>{git.stashes.length}</small></header>
          <ul>{git.stashes.map((stash) => (
            <li key={stash.id} className="git-row">
              <p title={stash.title}><strong>{stash.title}</strong></p>
              <span className="git-row-tools" data-always="">
                <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={`Delete ${stash.title}`} title="Delete" onClick={() => void run(["stash", "drop", stash.id])}><Trash2 /></Button>
                <Button size="icon-xs" variant="ghost" disabled={busy} aria-label={`Bring back ${stash.title}`} title="Bring back" onClick={() => void run(["stash", "pop", stash.id])}><ArchiveRestore /></Button>
              </span>
            </li>
          ))}</ul>
        </section>}
      </div>
      {git.changed > 0 && (
        <form className="git-commit" onSubmit={(event) => { event.preventDefault(); if (canCommit) void commit(false); }}>
          <textarea aria-label="Commit message" placeholder="What did you change?" rows={2} value={message} onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }} />
          <div>
            <Button type="button" size="sm" shape="capsule" variant="ghost" disabled={!canCommit || !canPush} onClick={() => void commit(true)}>{all ? "Commit all and push" : "Commit and push"}</Button>
            <Button type="submit" size="sm" shape="capsule" disabled={!canCommit}>{all ? "Commit all" : "Commit"}</Button>
          </div>
        </form>
      )}
    </>
  );
}

export function HistoryList({ git, busy, chosen, pick, onMore }: Omit<ListProps, "run"> & { readonly onMore: () => void }) {
  return (
    <div className="git-rows">
      {git.commits.length === 0 ? <p className="git-note">No commits yet.</p> : (
        <ul>{git.commits.map((commit) => (
          <li key={commit.id} className="git-row">
            <button type="button" aria-current={(chosen?.kind === "commit" && chosen.id === commit.id) || undefined} title={commit.title} onClick={() => pick({ kind: "commit", id: commit.id })}>
              <strong>{commit.title}</strong>
              <small>{commit.unsent && <em data-new="">Not pushed</em>}<bdi>{commit.by} · {commit.when}</bdi></small>
            </button>
          </li>
        ))}</ul>
      )}
      {git.more && <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={onMore}>Show more</Button>}
    </div>
  );
}
