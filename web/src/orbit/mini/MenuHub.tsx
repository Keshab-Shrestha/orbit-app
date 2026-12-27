import {useOperations} from "../automations/operationFeed";
import { lazy, Suspense } from "react";
const PluginTimeline = lazy(() =>
  import("../knowledge/PluginTimeline").then((module) => ({ default: module.PluginTimeline })),
);
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@orbit/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import {
  ArrowUpRight,
  Activity,
  ShieldCheck,
  MessageCircle,
  Settings,
  SquarePen,
  Mic,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { OrbitAppIcon } from "../../components/OrbitAppIcon";
import { ChildApproval } from "../../components/chat/ChildThreadApprovals";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { navigateGroup } from "../../lib/groupNavigation";
import { PlaybackToggle } from "../../speech/PlaybackToggle";
import { useSpeechOut } from "../../speech/useSpeechOut";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentScope, usePreparedConnection } from "../../state/session";
import { environmentShell, useEnvironmentShellStatus } from "../../state/shell";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { CompanionStrip } from "../voice/DesktopCompanion";
import { spokenText } from "../voice/spokenText";
import { Composer, Section, TelegramRow, type PanelViewProps } from "./PanelView";
import { miniOpenHref, miniThreadState } from "./miniLogic";
import type { useQuickMessage } from "./useMini";

type Quick = ReturnType<typeof useQuickMessage>;
const voiceHref = miniOpenHref("/settings/voice");
const action = "rounded-lg p-1.5 hover:bg-muted disabled:opacity-50";
const InboxLink = lazy(() => import("./InboxLink"));
function OpenChat({ thread }: { thread: EnvironmentThreadShell }) {
  const router = useRouter();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const href = miniOpenHref(
    router.buildLocation({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
      .pathname,
  );
  return (
    <a
      data-nav
      href={href}
      title={thread.title}
      className="flex min-w-0 items-center gap-1 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      <span className="truncate">{thread.title}</span>
      <ArrowUpRight size={13} className="shrink-0" />
    </a>
  );
}

function Review({ thread }: { thread: EnvironmentThreadShell }) {
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const live = useEnvironmentShellStatus(thread.environmentId) === "live";
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref));
  return (
    <>
      <OpenChat thread={thread} />
      {!live
        ? "Disconnected · Review in Orbit"
        : !requests?.approvals.length
          ? "Open chat to review"
          : requests.approvals.map((approval) => (
              <details key={approval.requestId} className="my-1">
                <summary className="cursor-pointer py-1 text-[var(--orbit-warn)]">
                  Review · {approval.requestKind}
                </summary>
                {approval.detail?.trim() && approval.responseCapability === "live" ? (
                  <ChildApproval
                    validateOnce={() =>
                      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) &&
                      appAtomRegistry.get(environmentShell.statusAtom(thread.environmentId)) ===
                        "live" &&
                      Boolean(
                        appAtomRegistry
                          .get(environmentThreadDetails.pendingRequestsAtom(ref))
                          ?.approvals.some(
                            (current) =>
                              current.requestId === approval.requestId &&
                              current.responseCapability === "live" &&
                              current.detail === approval.detail &&
                              current.createdAt === approval.createdAt,
                          ),
                      )
                    }
                    entry={{ thread: ref, title: thread.title, approval }}
                  />
                ) : (
                  <p>{approval.reason || approval.detail} Open the chat to review this request.</p>
                )}
              </details>
            ))}
    </>
  );
}

const QuickReply = memo(function QuickReply({ text }: { text: string }) {
  return (
    <div className="orbit-menu-reply" dir="auto">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              children
            ),
          img: ({ alt }) => alt || null,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

function QuickConversation({
  quick,
  environmentId,
}: {
  quick: Quick;
  environmentId: EnvironmentId;
}) {
  const thread = quick.fresh ? undefined : quick.recent;
  const items = useThreadVisibleTurnItems(thread ? scopeThreadRef(environmentId, thread.id) : null);
  const messages: { id: string; text: string; mine: boolean; readable: boolean }[] = items
    .flatMap((row) =>
      row.item.type === "user_message" || row.item.type === "assistant_message"
        ? [
            {
              id: row.sourceItemId,
              text: row.item.text,
              mine: row.item.type === "user_message",
              readable: row.item.type === "assistant_message" && !row.item.streaming,
            },
          ]
        : [],
    )
    .slice(-30);
  const preview = thread?.source.latestVisibleMessage;
  const running = thread && miniThreadState(thread) === "running";
  if (!messages.length && preview?.text) {
    messages.push({
      id: preview.id,
      mine: preview.role === "user",
      text: preview.text,
      readable: !running && preview.role === "assistant",
    });
  }
  const last = messages.at(-1);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const latest = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (last?.mine) follow.current = true;
    if (!el || !follow.current) return;
    const reply = latest.current;
    el.scrollTop =
      reply && reply.offsetHeight > el.clientHeight - 16 ? reply.offsetTop - 8 : el.scrollHeight;
  }, [last?.id, last?.text, last?.mine]);
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const settings = useClientSettings();
  const { speak, stop, phase, paused, setPaused } = useSpeechOut();
  const playback = useRef<AbortController | null>(null);
  const [problem, setProblem] = useState("");
  const text = quick.state.text;
  const input = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: "menu-quick-" + (thread?.id ?? "new"),
    disabled: quick.state.sending,
    offerSetup: false,
    readDraft: () => ({ text, selection: { start: text.length, end: text.length } }),
    commitDraft: quick.setText,
  });
  const { cancel } = input;
  useEffect(() => {
    function end() {
      playback.current?.abort();
      stop();
      cancel();
    }
    function hidden() {
      if (document.hidden) end();
    }
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("orbit-panel-hide", end);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("orbit-panel-hide", end);
      end();
    };
  }, [cancel, stop]);
  const recording = input.state.phase === "recording";
  const busy = input.blocksSubmission;
  const playing = phase !== "idle";
  const speechLabel = playing ? "Stop reading" : "Read aloud";
  return (
    <>
      {(quick.title || thread) && (
        <div className="orbit-menu-thread">
          {thread ? (
            <OpenChat thread={thread} />
          ) : (
            <span className="text-xs text-muted-foreground">New Quick Chat</span>
          )}
          {phase === "playing" && <PlaybackToggle paused={paused} setPaused={setPaused} />}
          {last?.readable && prepared && (
            <button
              type="button"
              className="orbit-menu-speech"
              aria-label={speechLabel}
              title={speechLabel}
              data-playing={playing}
              disabled={busy}
              onClick={async () => {
                playback.current?.abort();
                if (playing) {
                  stop();
                  return;
                }
                const controller = new AbortController();
                playback.current = controller;
                setProblem("");
                try {
                  await speak({
                    key: "menu-" + last.id,
                    text: spokenText(last.text),
                    prepared,
                    signal: controller.signal,
                    voice: settings.ttsVoice,
                    speed: settings.ttsSpeed,
                  });
                } catch {
                  if (!controller.signal.aborted)
                    setProblem("Check your voice pack in Voice settings.");
                }
              }}
            >
              {playing ? (
                <Square aria-hidden size={12} fill="currentColor" />
              ) : (
                <Volume2 aria-hidden size={16} />
              )}
            </button>
          )}
          <button
            className={action + " shrink-0"}
            title={quick.fresh ? "Continue latest Quick Chat" : "New Quick Chat"}
            aria-label={quick.fresh ? "Continue latest Quick Chat" : "New Quick Chat"}
            disabled={busy || quick.state.sending}
            onClick={quick.toggleFresh}
          >
            {quick.fresh ? <X size={15} /> : <SquarePen size={15} />}
          </button>
        </div>
      )}
      <div
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}
        className="orbit-menu-messages"
      >
        {messages.length === 0 && (
          <div className="orbit-menu-empty">
            <div className="orbit-menu-sky" aria-hidden="true">
              <i />
              <i />
              <i />
              <OrbitAppIcon className="size-14" />
            </div>
            <h2>
              {recording ? "Listening…" : thread ? "Ready when you are" : "What’s on your mind?"}
            </h2>
            <p>
              {input.available
                ? "Type a message or tap the mic."
                : "Type a message to get started."}
            </p>
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} ref={message === last ? latest : undefined}>
            {message.mine ? (
              <div className="orbit-menu-own" dir="auto">
                {message.text}
              </div>
            ) : (
              <QuickReply text={message.text} />
            )}
          </div>
        ))}
        {last?.mine && running && (
          <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
            <span className="orbit-panel-spinner size-3 animate-spin rounded-full border border-current border-t-transparent" />
            Working…
          </p>
        )}
      </div>
      {(problem || input.state.phase === "error" || !input.available || input.setup.open) && (
        <a className="px-3 py-1 text-xs hover:underline" href={voiceHref}>
          {problem || input.state.error || "Set up voice in Settings ↗"}
        </a>
      )}
      {busy && (
        <div
          role="status"
          className="flex max-h-20 items-center gap-2 overflow-auto px-3 py-1 text-xs"
        >
          <span className="flex-1">
            {input.preview
              ? input.preview.committed + input.preview.tentative
              : recording
                ? "Listening…"
                : "Preparing dictation…"}
          </span>
          <button className={action} aria-label="Cancel dictation" onClick={cancel}>
            <X size={14} />
          </button>
        </div>
      )}
      <Composer
        quick={quick}
        locked={busy}
        mic={
          <button
            className={action}
            data-recording={recording}
            aria-label={recording ? "Finish dictation" : "Dictate message"}
            title={
              recording ? "Finish dictation" : "Dictate via " + input.transcriptionEnvironmentLabel
            }
            disabled={!input.available || quick.state.sending || (busy && !recording)}
            onClick={() => {
              if (recording) {
                void input.stop();
                return;
              }
              playback.current?.abort();
              stop();
              setProblem("");
              void input.start();
            }}
          >
            {recording ? <Square size={15} fill="currentColor" /> : <Mic size={16} />}
          </button>
        }
      />
    </>
  );
}

const tabs = [
  { name: "Quick Chat", Icon: MessageCircle },
  { name: "Approvals", Icon: ShieldCheck },
  { name: "Activity", Icon: Activity },
];

export function MenuHub({
  quick,
  sections,
  telegram,
}: Pick<PanelViewProps, "sections" | "telegram"> & { quick: Quick }) {
  const [tab, setTab] = useState("Quick Chat");
  const plan=useOperations(tab==="Activity");
  const batches=plan.rows.filter(row=>!row.end);
  const decisions=plan.rows.filter(row=>row.attention).length;
  const threads = useThreadShells().filter((t) => !t.archivedAt && !t.deletedAt);
  const running = threads.filter((t) => miniThreadState(t) === "running").length;
  const direct = threads.filter((t) => t.hasPendingApprovals);
  const pending = direct.length
    ? direct
    : threads.filter((t) => t.pendingSubagentRequest === "approval");
  const projects = useProjects();
  useEffect(() => {
    const chat = () => setTab("Quick Chat"),
      review = () => setTab("Approvals"),
      activity = () => setTab("Activity");
    const events = {
      "orbit-panel-show": chat,
      "orbit-panel-chat": chat,
      "orbit-panel-approvals": review,
      "orbit-panel-activity": activity,
    };
    for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn);
    };
  }, []);
  return (
    <>
      <header className="orbit-menu-head">
        <OrbitAppIcon className="mr-1 size-6 shrink-0" />
        <h1>Orbit</h1>
        {running > 0 && (
          <button onClick={() => setTab("Activity")} className="orbit-menu-running">
            {running} running
          </button>
        )}
        <a
          data-nav
          href={miniOpenHref("/settings")}
          aria-label="Settings"
          title="Settings"
          className={action + " ml-auto"}
        >
          <Settings size={16} />
        </a>
        <a
          data-nav
          href={miniOpenHref("/")}
          aria-label="Open Orbit"
          title="Open Orbit"
          className={action}
        >
          <ArrowUpRight size={18} />
        </a>
      </header>
      <nav onKeyDown={navigateGroup} aria-label="Orbit menu" className="orbit-menu-tabs">
        {tabs.map(({ name, Icon }) => (
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
            <Icon aria-hidden size={14} />
            {name}
            {name === "Approvals" && pending.length > 0 && <span>{pending.length}</span>}
          </button>
        ))}
      </nav>
      {tab === "Quick Chat" ? (
        quick.environmentId ? (
          <QuickConversation
            key={quick.fresh ? "fresh" : (quick.recent?.id ?? "new")}
            quick={quick}
            environmentId={quick.environmentId}
          />
        ) : (
          <p className="m-auto text-xs">Connecting to Orbit…</p>
        )
      ) : tab === "Approvals" ? (
        <div className="min-h-0 flex-1 select-text overflow-y-auto px-3 text-xs [overflow-wrap:anywhere]">
          {"__TAURI_INTERNALS__" in window && (
            <Suspense fallback={null}>
              <PluginTimeline approvals />
            </Suspense>
          )}
          {!pending.length && (
            <div className="orbit-menu-empty">
              <ShieldCheck
                className="mb-2 text-[var(--orbit-success)]"
                size={38}
                strokeWidth={1.4}
              />
              <h2>No chat approvals</h2>
              <p>No chats waiting for approval.</p>
              {"__TAURI_INTERNALS__" in window && <Suspense fallback={null}><InboxLink /></Suspense>}
            </div>
          )}
          {pending.map((thread) => (
            <article
              className="my-3 rounded-xl border border-border bg-background/50 p-3"
              key={thread.environmentId + ":" + thread.id}
            >
              <p className="text-muted-foreground">
                {projects.find(
                  (p) => p.environmentId === thread.environmentId && p.id === thread.projectId,
                )?.title ?? thread.environmentId}
              </p>
              <Review thread={thread} />
            </article>
          ))}
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-2">
            <a className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-muted" href={miniOpenHref("/orbit/dashboard#personal-briefing-menu")}>
              <span>Today’s plan</span>
              <span className="text-muted-foreground">{plan.offline||!plan.now?"Open briefing":batches.length+" open batches · "+decisions+" to review"}</span>
              <ArrowUpRight size={13}/>
            </a>
            {!batches.length&&!decisions&&!sections.running.length && !sections.needsYou.length && !sections.recent.length && (
              <div className="orbit-menu-empty">
                <Activity className="mb-2 text-muted-foreground" size={36} strokeWidth={1.4} />
                <h2>Nothing running</h2>
                <p>Active and recent chats will appear here.</p>
              </div>
            )}
            <Section title="Needs you" rows={sections.needsYou} />
            <Section title="Running" rows={sections.running} />
            <Section title="Recent" rows={sections.recent.map(row => {
              const thread = threads.find(t => row.key === t.environmentId + ":" + t.id);
              if (!thread || !Number.isFinite(Date.parse(thread.updatedAt))) return row;
              const when = new Date(thread.updatedAt).toLocaleString(undefined, {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"});
              return {...row, label: row.label + ", " + when, secondary:[row.secondary, when].filter(Boolean).join(" · ")};
            })} />
          </div>
          {telegram.tone === "idle" ? <a className="px-4 py-1 text-xs text-muted-foreground hover:underline" data-nav href={telegram.href} aria-label={`Telegram, ${telegram.text}`}>Telegram</a> : <TelegramRow telegram={telegram} />}
        </>
      )}
      <div className="orbit-menu-companion"><CompanionStrip href={voiceHref} /></div>
    </>
  );
}
