import { Plus, X, ArrowUp, Send, Settings } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import { OrbitAppIcon } from "../../components/OrbitAppIcon";
import "../orbit.css";
import "./panel.css";
import { canSubmitQuick, miniOpenHref, quickKeyAction, type QuickState } from "./miniLogic";
import {
  isPanelNavKey,
  PANEL_SETTINGS_PATH,
  panelIsEmpty,
  panelNavIndex,
  type PanelRow,
  type PanelSections,
  type PanelTelegram,
  type PanelTone,
} from "./panelLogic";

// ADR-108. The panel: a rounded card with a header, the threads, the Telegram row and a quick message.
// It is presentational: the window and the data hooks live in MiniBar.tsx. Links go through `/__open`, which the desktop shell checks.

export interface PanelQuick {
  readonly state: QuickState;
  readonly setText: (text: string) => void;
  readonly submit: () => void;
  readonly fresh?: boolean;
  readonly title?: string | undefined;
  readonly toggleFresh?: () => void;
}

export interface PanelViewProps {
  children?: ReactNode;
  /** `panel`: a 12 px clear margin holds the shadow. `bar`: the card fills the window. */
  readonly variant: "panel" | "bar";
  readonly sections: PanelSections;
  readonly telegram: PanelTelegram;
  readonly quick: PanelQuick;
  /** Escape. The panel asks the desktop shell to hide it. */
  readonly onEscape?: () => void;
}

const TONE_COLOR: Record<PanelTone, string> = {
  success: "var(--orbit-success)",
  danger: "var(--orbit-danger)",
  idle: "var(--orbit-fg-2)",
};

const FOCUS_RING =
  "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--orbit-accent)]";

function RowMark({ kind }: { readonly kind: PanelRow["kind"] }) {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      {kind === "needsYou" ? (
        <span className="size-2 rounded-full bg-[var(--orbit-warn)]" />
      ) : kind === "running" ? (
        <span className="orbit-panel-spinner size-3 animate-spin rounded-full border-2 border-[color-mix(in_srgb,var(--orbit-live)_28%,transparent)] border-t-[var(--orbit-live)]" />
      ) : (
        <span className="size-1.5 rounded-full bg-[var(--orbit-fg-3)] opacity-60" />
      )}
    </span>
  );
}

function ThreadRow({ row }: { readonly row: PanelRow }) {
  return (
    <li>
      <a
        data-nav
        href={row.href}
        aria-label={row.label}
        title={row.title}
        className={`flex h-9 items-center gap-2.5 rounded-[9px] px-2.5 transition-colors duration-150 hover:bg-[var(--orbit-inset-bg-hover)] ${FOCUS_RING}`}
      >
        <RowMark kind={row.kind} />
        <span className="min-w-0 flex-1">
          <span
            className={`block truncate text-[length:var(--orbit-text-body)] leading-4 ${
              row.kind === "recent" ? "text-[var(--orbit-fg-2)]" : "font-medium text-[var(--orbit-fg)]"
            }`}
          >
            {row.title}
          </span>
          {row.secondary === null ? null : (
            <span className="block truncate text-[length:var(--orbit-text-caption)] leading-[14px] text-[var(--orbit-fg-3)]">
              {row.secondary}
            </span>
          )}
        </span>
      </a>
    </li>
  );
}

export function Section({ title, rows }: { readonly title: string; readonly rows: ReadonlyArray<PanelRow> }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="pt-2">
      <h2 className="px-2 pb-1 pt-1 text-[length:var(--orbit-text-caption)] font-medium uppercase tracking-[0.06em] text-[var(--orbit-fg-3)]">
        {title}
      </h2>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <ThreadRow key={row.key} row={row} />
        ))}
      </ul>
    </section>
  );
}

function Header() {
  const ghost = `inline-flex h-7 items-center justify-center rounded-[8px] text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg-2)] transition-colors duration-150 hover:bg-[var(--orbit-inset-bg-hover)] hover:text-[var(--orbit-fg)] ${FOCUS_RING}`;
  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--orbit-border-subtle)] px-3.5">
      <div className="flex items-center gap-2 text-[var(--orbit-fg)]">
        <OrbitAppIcon className="size-5 shrink-0" />
        <h1 className="text-[length:var(--orbit-text-body)] font-semibold tracking-[-0.01em]">Orbit</h1>
      </div>
      <nav aria-label="Orbit" className="flex items-center gap-1">
        <a data-nav href={miniOpenHref("/")} aria-label="Open Orbit" className={`${ghost} px-2.5`}>
          Open
        </a>
        <a
          data-nav
          href={miniOpenHref(PANEL_SETTINGS_PATH)}
          aria-label="Settings"
          title="Settings"
          className={`${ghost} w-7`}
        >
          <Settings aria-hidden="true" className="size-[15px]" />
        </a>
      </nav>
    </header>
  );
}

export function TelegramRow({ telegram }: { readonly telegram: PanelTelegram }) {
  const color = TONE_COLOR[telegram.tone];
  return (
    <div className="shrink-0 px-2 pb-2 pt-1">
      <a
        data-nav
        href={telegram.href}
        aria-label={`Telegram, ${telegram.text}`}
        className={`flex h-9 items-center gap-2.5 rounded-[9px] px-2.5 transition-colors duration-150 hover:bg-[var(--orbit-inset-bg-hover)] ${FOCUS_RING}`}
      >
        <Send aria-hidden="true" className="size-4 shrink-0 text-[var(--orbit-fg-2)]" />
        <span className="flex-1 text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg)]">Telegram</span>
        <span
          title={telegram.text}
          className="max-w-[180px] truncate rounded-full px-2 py-0.5 text-[length:var(--orbit-text-caption)] font-medium leading-4"
          style={{ color, backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }}
        >
          {telegram.text}
        </span>
      </a>
    </div>
  );
}

export function Composer({ quick, mic, locked }: { readonly quick: PanelQuick; mic?: ReactNode; locked?: boolean }) {
  const { state, setText, submit } = quick;
  return (
    <div data-menu-composer={mic ? "true" : undefined} className="shrink-0 border-t border-[var(--orbit-border-subtle)] bg-[var(--orbit-inset-bg)] px-3 pb-3 pt-2.5">
      <label htmlFor="panel-quick-message" className="sr-only">
        Message Orbit
      </label>
      <div className="flex h-9.5 items-center gap-1 rounded-[11px] border border-[var(--orbit-border)] bg-[var(--orbit-card-bg)] pl-3 pr-1 shadow-[var(--orbit-shadow-sm)] transition-[border-color,box-shadow] duration-150 focus-within:border-[var(--orbit-accent)] focus-within:ring-2 focus-within:ring-[color-mix(in_srgb,var(--orbit-accent)_22%,transparent)]">
        {!mic && quick.toggleFresh && quick.title && (
          <button type="button" disabled={locked || state.sending} onClick={quick.toggleFresh}
            aria-label={quick.fresh ? "Continue latest Quick Chat" : "New Quick Chat"}
            title={quick.fresh ? "Continue latest Quick Chat" : "New Quick Chat"}
            className="shrink-0 cursor-pointer p-1">
            {quick.fresh ? <X size={15} /> : <Plus size={15} />}
          </button>
        )}
        <input
          id="panel-quick-message"
          type="text"
          value={state.text}
          disabled={locked || state.sending}
          maxLength={4000}
          placeholder={state.sending ? "Sending…" : mic ? "Message Orbit…" : quick.fresh || !quick.title ? "New Quick Chat…" : "Continue · " + quick.title}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            const action = quickKeyAction({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: event.nativeEvent.isComposing,
            });
            if (action === "send") {
              event.preventDefault();
              submit();
            }
          }}
          className="h-full min-w-0 flex-1 select-text bg-transparent text-[length:var(--orbit-text-body)] text-[var(--orbit-fg)] outline-none placeholder:text-[var(--orbit-fg-3)] disabled:opacity-60"
        />
        {mic}
        <button
          type="button"
          aria-label="Send"
          disabled={locked || !canSubmitQuick(state)}
          onClick={submit}
          className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--orbit-accent)] text-[var(--orbit-accent-on)] transition-[opacity,transform] duration-150 active:scale-[0.92] disabled:cursor-default disabled:opacity-30 ${FOCUS_RING}`}
        >
          <ArrowUp aria-hidden="true" className="size-4" />
        </button>
      </div>
      {state.receipt && <p role="status" className="px-1 pt-1.5 text-[length:var(--orbit-text-caption)] leading-4">{state.receipt}</p>}
      {state.error === null ? null : (
        <p
          role="alert"
          className="px-1 pt-1.5 text-[length:var(--orbit-text-caption)] leading-4 text-[var(--orbit-danger)]"
        >
          {state.error}
        </p>
      )}
    </div>
  );
}

/** Arrow keys move the focus along the links. Escape asks the shell to hide the panel. */
function usePanelKeys(root: RefObject<HTMLElement | null>, onEscape: (() => void) | undefined) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (onEscape !== undefined) {
          event.preventDefault();
          onEscape();
        }
        return;
      }
      const container = root.current;
      if (container === null || !isPanelNavKey(event.key) || event.target instanceof HTMLInputElement) return;
      const items = Array.from(container.querySelectorAll<HTMLElement>("[data-nav]"));
      const next = panelNavIndex(items.indexOf(document.activeElement as HTMLElement), items.length, event.key);
      if (next < 0) return;
      event.preventDefault();
      items[next]?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [root, onEscape]);
}

/** The shell shows the panel again: play the fade once more. */
function useReplayOnShow(card: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const replay = () => {
      const element = card.current;
      if (element === null) return;
      element.style.animation = "none";
      void element.offsetWidth;
      element.style.animation = "";
    };
    window.addEventListener("orbit-panel-show", replay);
    return () => window.removeEventListener("orbit-panel-show", replay);
  }, [card]);
}

/** The window is clear: the page shows no body colour of its own, and never scrolls. */
export function useClearBackground() {
  useEffect(() => {
    const root = document.documentElement;
    const targets = [root, document.body];
    const previous = targets.map((element) => element.style.background);
    const overflow = root.style.overflow;
    for (const element of targets) element.style.background = "transparent";
    root.style.overflow = "hidden";
    return () => {
      targets.forEach((element, index) => {
        element.style.background = previous[index] ?? "";
      });
      root.style.overflow = overflow;
    };
  }, []);
}

export function PanelView({ variant, sections, telegram, quick, onEscape, children }: PanelViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  usePanelKeys(root, onEscape);
  useReplayOnShow(card);
  useClearBackground();
  const empty = panelIsEmpty(sections);
  return (
    <div
      ref={root}
      data-variant={variant}
      className={`fixed inset-0 select-none ${variant === "panel" ? "p-3" : ""}`}
    >
      <div
        ref={card}
        data-liquid-panel=""
        data-menu-hub={children ? "true" : undefined}
        className={`orbit-panel-card flex h-full flex-col overflow-hidden border border-[var(--orbit-border)] bg-[var(--orbit-surface-raised)] text-[var(--orbit-fg)] ${
          variant === "panel" ? "rounded-[14px]" : "rounded-[14px]"
        }`}
      >
        {children ?? (<>
        <Header />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 [mask-image:linear-gradient(to_bottom,#000_calc(100%-14px),transparent)]">
          {empty ? (
            <p className="flex h-full min-h-24 items-center justify-center text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
              Nothing is running.
            </p>
          ) : (
            <>
              <Section title="Needs you" rows={sections.needsYou} />
              <Section title="Running" rows={sections.running} />
              <Section title="Recent" rows={sections.recent} />
            </>
          )}
        </div>
        <TelegramRow telegram={telegram} />
        <Composer quick={quick} />
        </>)}
      </div>
    </div>
  );
}

/** The resting pill of the floating bar. */
export function Pill({
  waiting,
  running,
  telegram,
  telegramLabel,
}: {
  readonly waiting: number;
  readonly running: number;
  readonly telegram: PanelTone;
  readonly telegramLabel: string;
}) {
  useClearBackground();
  const text =
    "whitespace-nowrap text-[length:var(--orbit-text-caption)] tabular-nums leading-none text-[var(--orbit-fg-2)]";
  return (
    <div
      data-variant="pill"
      className="orbit-pill-card fixed inset-0 flex select-none items-center justify-between gap-2 overflow-hidden rounded-full border border-[var(--orbit-border)] bg-[var(--orbit-surface-raised)] px-3.5 text-[var(--orbit-fg)]"
    >
      <span className="flex items-center gap-2">
        <OrbitAppIcon className="size-5 shrink-0" />
        <span className="text-[length:var(--orbit-text-body)] font-semibold">Orbit</span>
      </span>
      <span className="flex items-center gap-2.5">
        {waiting > 0 ? (
          <span className={`flex items-center gap-1.5 ${text}`}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--orbit-warn)]" />
            {waiting} waiting
          </span>
        ) : null}
        {running > 0 ? (
          <span className={`flex items-center gap-1.5 ${text}`}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--orbit-live)]" />
            {running} running
          </span>
        ) : null}
        {waiting === 0 && running === 0 ? <span className={text}>Idle</span> : null}
        <span
          role="img"
          aria-label={telegramLabel}
          className="size-1.5 rounded-full"
          style={{ backgroundColor: TONE_COLOR[telegram] }}
        />
      </span>
    </div>
  );
}
