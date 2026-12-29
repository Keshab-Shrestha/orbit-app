import { macDesktop } from "../../lib/macDefaults";
import type { BranchActivity, NeedsYouItem } from "../api";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import type { TaskRun } from "@orbit/contracts";
import { recordedRunChecks, taskEvidenceItems } from "@orbit/shared/runEvidence";
import { Link, useNavigate } from "@tanstack/react-router";
import { useVoiceActions } from "../voice/voiceActions";
import { useEffect } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProject, useThreadShell, useThreadStatus, useThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { threadFamilies } from "../../state/threads";
import type { HomeAttentionItem } from "./homeAttention";

import { Button } from "../../components/ui/button";
import type { ExtraAttention } from "../inbox/inboxModel";
import { Mono, StatusDot, type OrbitStatusTone } from "../ui";

const KIND: Record<NeedsYouItem["kind"], { tone: OrbitStatusTone; word: string; action: string; tab: "board" | "inbox" }> = {
  approval: { tone: "warn", word: "Approval", action: "Review", tab: "board" },
  failed: { tone: "danger", word: "Failed", action: "See why", tab: "board" },
  reply: { tone: "idle", word: "Reply", action: "Open reply", tab: "inbox" },
};

/** The item id is a task id for approval and failed rows: the Board opens that task. Replies open their tab. */
const openItem = (navigate: ReturnType<typeof useNavigate>, item: NeedsYouItem) =>
  void navigate({
    to: "/orbit/work",
    search: { tab: macDesktop ? "inbox" : KIND[item.kind].tab },
    ...(item.kind === "approval" || item.kind === "failed" ? { hash: item.id } : {}),
  });

const EXTRA_TONE: OrbitStatusTone = "warn";

const ATTENTION_ACTION = "text-[length:var(--orbit-text-caption)] font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";

function AttentionSource({ target, run, runs }: {
  readonly target: NonNullable<HomeAttentionItem["target"]>;
  readonly run: TaskRun | undefined;
  readonly runs: ReadonlyArray<TaskRun>;
}) {
  const { environmentId, threadId } = target;
  const { presentation: machine } = useEnvironmentPresentation(environmentId);
  const shell = useThreadShell(target);
  const projectId = run?.projectId ?? shell?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const status = useThreadStatus(run ? target : null);
  const items = useThreadVisibleTurnItems(run ? target : null);
  useEffect(() => {
    if (run) return threadFamilies.mount(appAtomRegistry, environmentId, threadId);
  }, [environmentId, threadId, run]);
  const checks = run && status === "live" ? recordedRunChecks(taskEvidenceItems(items, run, runs)) : [];
  // Only show a checkout from the same environment and project as the linked chat.
  const checkout = shell && shell.projectId === projectId ? shell.worktreePath ?? project?.workspaceRoot : null;
  const location = [machine?.entry.target.label, project?.title, shell?.branch].filter(Boolean).join(" · ");
  const passed = checks.filter((check) => check.passed).length;
  const failed = checks.filter(c=>!c.passed && !c.inconclusive).length;
  const unconfirmed = checks.length-passed-failed;
  return (
    <>
      {(location || checkout) && (
        <p className="flex flex-wrap gap-x-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          {location && <span>{location}</span>}
          {checkout && <Mono className="[overflow-wrap:anywhere]" aria-label="Run checkout">{checkout}</Mono>}
        </p>
      )}
      {run && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          {checks.length ? (
            <>
              {failed > 0 && <StatusDot tone="danger" label={`${failed} failed`} />}
              {unconfirmed > 0 && <StatusDot tone="warn" label={`${unconfirmed} to recheck`} />}
              {passed > 0 && <StatusDot tone="success" label={`${passed} passed`} />}
              <Mono className="[overflow-wrap:anywhere]" title={checks.at(-1)?.command}>{checks.at(-1)?.command}</Mono>
            </>
          ) : (
            <span>{status === "live" ? "No checks recorded" : status === "deleted" ? "Run evidence unavailable" : "Loading run evidence…"}</span>
          )}
        </div>
      )}
    </>
  );
}

export function useDecisionNavigation() {
  // Each kind opens its Work tab: board (tasks), inbox (reply drafts). The extra kinds open their own page.
  const navigate = useNavigate();
  const openExtra = (kind: ExtraAttention["kind"]) =>
    kind === "improvements"
      ? navigate({ to: "/orbit/work", search: { tab: "inbox" }, hash: "improvement-review" })
      : kind === "goals"
      ? navigate({ to: "/orbit/work", search: macDesktop ? { tab: "inbox" } : { tab: "board", view: "goals" } })
      : kind === "memory"
      ? navigate({ to: "/orbit/memory", search: { tab: "facts" } })
      : kind === "skills"
        ? navigate({ to: "/orbit/library", search: { tab: "skills", skillView: "pending" } })
        : navigate({ to: "/settings/connections", search: { tab: "channels" } });
  const openDecision = async (item: HomeAttentionItem) => {
    if (item.target) {
      await navigate({ to: "/$environmentId/$threadId", params: item.target,
        search: item.run && !item.approval ? { run: item.run.id } : {} });
    } else openItem(navigate,item);
  };
  return {navigate, openExtra, openDecision};
}

// A spoken briefing numbers decisions even while the review dialog is closed.
export function useDecisionVoice(items: readonly HomeAttentionItem[], extra: readonly ExtraAttention[]) {
  const {openDecision, openExtra} = useDecisionNavigation();
  useVoiceActions([...extra.map((row, index) => ({
    phrases: [`open decision ${index + 1}`, `review ${row.title}`],
    run: async () => { await openExtra(row.kind); return row.title; },
  })), ...items.map((item, index) => ({
    phrases: [`open decision ${extra.length + index + 1}`, `review ${item.title}`],
    run: async () => {
      await openDecision(item);
      return item.title;
    },
  }))]);
}

export function NeedsYouList({ items, extra = [], runs = [] }: { readonly items: ReadonlyArray<HomeAttentionItem>; readonly extra?: ReadonlyArray<ExtraAttention>; readonly runs?: ReadonlyArray<TaskRun> }) {
  const {navigate, openExtra, openDecision} = useDecisionNavigation();
  return (
    <ul className="m-0 flex list-none flex-col p-0" data-testid="needs-you">
      {extra.map((row,index) => (
        <li
          key={row.kind}
          className="flex flex-col gap-1 rounded-md px-2 py-2.5 transition-colors hover:bg-[var(--color-background-button-secondary-hover)]"
        >
          <div className="flex items-center gap-3">
            <span className="text-xs tabular-nums text-muted-foreground">{index+1}</span>
            <span className="min-w-0 flex-1 truncate text-[length:var(--orbit-text-reading)] font-medium text-[var(--orbit-fg)]">
              {row.title}
            </span>
            <StatusDot tone={EXTRA_TONE} label="Waiting" />
            <Button size="orbit" variant="default" onClick={() => void openExtra(row.kind)}>
              {row.action}
            </Button>
          </div>
          <p className="break-words text-[length:var(--orbit-text-body)] leading-relaxed text-[var(--orbit-fg-2)]">{row.detail}</p>
        </li>
      ))}
      {items.map((item, index) => (
        <li
          key={JSON.stringify([item.target?.environmentId, item.kind, item.id])}
          className="flex min-w-0 flex-col gap-1.5 border-t border-border/60 px-2 py-2.5 first:border-t-0"
        >
          {item.groupStart && <h3 className="pt-1 text-sm font-semibold text-muted-foreground">{item.group}</h3>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-xs tabular-nums text-muted-foreground">{extra.length + index + 1}</span>
            <span className="min-w-0 flex-1 basis-40 break-words text-[length:var(--orbit-text-reading)] font-medium text-[var(--orbit-fg)]">
              {item.title}
            </span>
            <StatusDot tone={item.approval ? "warn" : KIND[item.kind].tone} label={
              item.recovery ? "Recovery" : item.approval === "tool" ? "Tool approval" : item.approval === "input" ? "Needs an answer" : item.approval === "goal" ? "Goal approval" : KIND[item.kind].word
            } />
            {item.ageLabel && <span className="text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">{item.ageLabel}</span>}
            {item.target ? (
              <Link
                to="/$environmentId/$threadId"
                params={item.target}
                search={item.run && !item.approval ? { run: item.run.id } : {}}
                aria-label={`Open chat for ${item.title}`}
                className={ATTENTION_ACTION}
              >
                Open chat
              </Link>
            ) : (
              <Button size="orbit" variant="default" onClick={() => openItem(navigate, item)}>{KIND[item.kind].action}</Button>
            )}
          </div>
          <p className="break-words text-[length:var(--orbit-text-body)] leading-relaxed text-[var(--orbit-fg-2)]">{item.detail}</p>
          {item.related && <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">Review affected assignments</summary>
            {item.related.map(row=><div className="space-y-1 py-1 text-xs" key={row.id}>
              <button type="button" className={ATTENTION_ACTION} onClick={()=>void openDecision(row)}>{row.title}</button>
              <p>{row.detail}</p>
            </div>)}
          </details>}
          {item.target && <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">Location and checks</summary>
            <AttentionSource target={item.target} run={item.run} runs={runs} />
          </details>}
          {item.boardTaskId && <Link
            to="/orbit/work"
            search={{ tab: "board" }}
            hash={item.boardTaskId}
            aria-label={`Review task ${item.title}`}
            className={`w-fit ${ATTENTION_ACTION}`}
          >Review task</Link>}
        </li>
      ))}
    </ul>
  );
}

export function BranchList({ branches }: { readonly branches: ReadonlyArray<BranchActivity> }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0" data-testid="branches">
      {branches.map((b) => (
        <li
          key={b.id}
          className="flex flex-col gap-1 border-t border-[var(--orbit-border-subtle)] py-2.5 first:border-t-0 first:pt-0 last:pb-0"
        >
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 truncate text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg)]" title={b.project}>
              {b.project}
            </span>
            <StatusDot tone={b.pushed ? "success" : "warn"} label={b.pushed ? "Pushed" : "Not pushed"} />
          </div>
          <div className="flex items-center gap-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            <Mono className="min-w-0 truncate rounded bg-[var(--orbit-inset-bg)] px-1.5 py-0.5" title={b.branch}>
              {b.branch}
            </Mono>
            <span aria-hidden="true" className="text-[var(--orbit-fg-3)]">·</span>
            <span className="shrink-0">{b.agent}</span>
          </div>
          <p className="truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">{b.lastCommit}</p>
        </li>
      ))}
    </ul>
  );
}
