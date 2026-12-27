import {macDesktop} from "../../lib/macDefaults";
import { clearObservation } from "./screenChanges";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouterState } from "@tanstack/react-router";
import { useVoiceRuntime } from "./voiceRuntime";
import { useVoiceActions, useVoiceTarget, normalizeSpeech, replayActive } from "./voiceActions";
import { spokenText } from "./spokenText";
import {
  modeFor,
  fieldNode,
  fieldText,
  validValue,
  writeField,
  indexOfSpoken,
  privateField,
} from "./controlOperations";
import { VoiceConfirmation, cancelPendingConfirmation } from "./confirmation";
import { activeDialog } from "./voiceDialog";

const pageSize = 6;
const selector =
  'button,[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="option"],[role^="menuitem"],[role="combobox"],input:not([type="hidden"]),textarea,select,summary,a[href]';
function controls(root: Element) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).flatMap((node) => {
    if (
      node.closest(
        '[inert],[hidden],[aria-hidden="true"],[data-screen-voice],[data-orbit-voice-controls],.phone-voice,[data-slot^=toast-],pre,article[data-message-id]',
      ) ||
      !node.getClientRects().length ||
      getComputedStyle(node).visibility !== "visible"
    )
      return [];
    const field =
      node instanceof HTMLInputElement ||
      node instanceof HTMLTextAreaElement ||
      node instanceof HTMLSelectElement;
    const label =
      node.getAttribute("aria-label") ||
      node
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ")
        .trim() ||
      (field ? node.labels?.[0]?.innerText : node.innerText) ||
      node.getAttribute("title") ||
      node.getAttribute("placeholder") ||
      node.closest("[data-slot=settings-row]")?.querySelector("h3")?.textContent;
    if (!label) return [];
    const name = spokenText(label.trim().replace(/\s+/g, " ")).slice(0, 76);
    const checked =
      node.getAttribute("aria-checked") ??
      node.getAttribute("aria-pressed") ??
      node.getAttribute("aria-selected") ??
      (node instanceof HTMLInputElement && node.type === "checkbox" ? String(node.checked) : null);
    const disabled = node.matches(":disabled,[aria-disabled=true],[data-disabled]");
    const state = disabled
      ? "unavailable"
      : checked === "true"
        ? "on"
        : checked === "false"
          ? "off"
          : "";
    const mode = modeFor(node, name);
    const display =
      fieldNode(node) &&
      !privateField(node, name) &&
      (node instanceof HTMLSelectElement || ["number", "range", "time", "date"].includes(node.type))
        ? spokenText(fieldText(node)).slice(0, 60)
        : "";
    return [
      { node, name, disabled, mode, label: [name, state, display].filter(Boolean).join(" · ") },
    ];
  });
}
type Entry = ReturnType<typeof controls>[number];
function focus(entry: Entry) {
  entry.node.scrollIntoView({ block: "center", inline: "nearest" });
  entry.node.focus({ preventScroll: true });
  entry.node.animate(
    [
      { outline: "3px solid currentColor", outlineOffset: "3px" },
      { outline: "1px solid transparent" },
    ],
    { duration: 1800 },
  );
}
type Selection = { entry: Entry; number: number; before: string; options: string[]; title: string };
type Review = Selection & { value?: string; summary: string };
const snapshot = (node: HTMLElement) => (fieldNode(node) ? node.value : "");
const optionsFor = (node: HTMLElement) =>
  node instanceof HTMLSelectElement
    ? Array.from(node.options).map((option) =>
        JSON.stringify([option.value, option.label, option.matches(":disabled")]),
      )
    : [];
const heading = (root: Element) =>
  root.getAttribute("aria-label") ||
  root.querySelector('h1,h2,[data-slot$="-title"]')?.textContent ||
  "";
export function ScreenControls() {
  const [guide, point] = useState<Entry | null>(null);
  const [dialog, setDialog] = useState(activeDialog);
  const href = useRouterState({ select: (s) => s.location.href });
  const [list, setList] = useState<Entry[]>([]);
  const [message, setMessage] = useState("");
  const [gate] = useState(() => new VoiceConfirmation());
  const [selected, pick] = useState<Selection | null>(null);
  const [review, preview] = useState<Review | null>(null);
  const reset = () => {
    gate.cancel();
    preview(null);
    pick(null);
    setMessage("");
  };
  useLayoutEffect(() => {
    if (!selected && !review) return;
    const clear = (ev: Event) => {
      if (ev.target instanceof Element && ev.target.closest("[data-screen-voice]")) return;
      reset();
    };
    document.addEventListener("input", clear, true);
    document.addEventListener("change", clear, true);
    document.addEventListener("visibilitychange", clear);
    const timer = setTimeout(
      () => {
        reset();
        setMessage("Review expired. Choose the control again.");
      },
      review ? 30000 : 90000,
    );
    return () => {
      clearTimeout(timer);
      document.removeEventListener("input", clear, true);
      document.removeEventListener("change", clear, true);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [selected, review, gate]);
  const [page, setPage] = useState(0);
  const runtime = useVoiceRuntime();
  useLayoutEffect(() => {
    reset();
    point(null);
    let current = activeDialog();
    setDialog(current);
    setList([]);
    setMessage("");
    const observer = new MutationObserver(() => {
      const next = activeDialog();
      if (next === current) return;
      clearObservation();
      current = next;
      point(null);
      reset();
      cancelPendingConfirmation();
      setDialog(next);
      setList([]);
      setMessage("");
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "aria-hidden", "data-open", "inert", "data-ending-style"],
    });
    return () => {
      observer.disconnect();
      clearObservation();
      gate.cancel();
    };
  }, [href]);
  const start = page * pageSize;
  const visible = list.slice(start, start + pageSize);
  useVoiceTarget(
    list.length
      ? JSON.stringify([page, visible.map((e) => e.label), selected?.number, review?.summary])
      : null,
  );
  const root = () =>
    dialog ??
    document.querySelector<HTMLElement>("[data-activity-scroll]") ??
    document.querySelector("[data-settings-page-scroll]") ??
    document.querySelector("main") ??
    document.body;
  const show = (query = "", index = 0) => {
    if (activeDialog() !== dialog) return "Screen changed. Try again.";
    reset();
    const rows = controls(root()).filter((e) =>
      normalizeSpeech(e.name).includes(normalizeSpeech(query)),
    );
    if (!rows.length) {
      setList([]);
      return "No matching controls.";
    }
    setList(rows);
    setPage(index);
    setMessage("");
    return describe(rows, index);
  };
  function describe(rows: Entry[], index: number) {
    return (
      rows
        .slice(index * pageSize, (index + 1) * pageSize)
        .map((e, i) => index * pageSize + i + 1 + ". " + e.label + ". " + e.mode)
        .join(". ") + (rows.length > (index + 1) * pageSize ? ". Say next controls." : ".")
    );
  }
  const fresh = (choice: Selection) => {
    const { entry } = choice;
    return (
      activeDialog() === dialog &&
      entry.node.isConnected &&
      root().contains(entry.node) &&
      heading(root()) === choice.title &&
      snapshot(entry.node) === choice.before &&
      JSON.stringify(optionsFor(entry.node)) === JSON.stringify(choice.options) &&
      controls(root()).some(
        (e) =>
          e.node === entry.node && e.mode === entry.mode && e.label === entry.label && !e.disabled,
      )
    );
  };
  const changed = () => {
    reset();
    setList([]);
    return "Controls changed. Say show controls again.";
  };
  const prepare = (choice: Selection, summary: string, value?: string) => {
    if (!fresh(choice)) return changed();
    gate.request(String(choice.number));
    preview({ ...choice, summary, ...(value === undefined ? {} : { value }) });
    return (
      summary +
      ". Say confirm control " +
      choice.number +
      " within thirty seconds or cancel control."
    );
  };
  const confirm = (value: string) => {
    if (
      !review ||
      indexOfSpoken(value) + 1 !== review.number ||
      !gate.consume(String(review.number)) ||
      !fresh(review)
    )
      return changed();
    const { entry } = review;
    reset();
    setList([]);
    if (review.value !== undefined && fieldNode(entry.node))
      return writeField(entry.node, review.value);
    if (entry.mode !== "Review") return "Choose a control first.";
    entry.node.click();
    return entry.name + ". Action requested.";
  };
  const select = (value: string, activate = false) => {
    const index = indexOfSpoken(value);
    const entry = list[index];
    if (!entry || !visible.includes(entry)) return "Choose a visible control number.";
    reset();
    if (entry.disabled) return "Unavailable.";
    const node = entry.node;
    const choice = {
      entry,
      number: index + 1,
      before: entry.mode === "Focus" ? "" : snapshot(node),
      options: optionsFor(node),
      title: heading(root()),
    };
    if (entry.mode === "Focus" || !activate) {
      if (
        activeDialog() !== dialog ||
        !controls(root()).some((e) => e.node === node && e.label === entry.label)
      )
        return changed();
      setList([]);
      focus(entry);
      return entry.label + ". Focused.";
    }
    if (!fresh(choice)) return changed();
    if (entry.mode === "Choose") {
      setList([]);
      node.click();
      return entry.name + ". Selected.";
    }
    if (entry.mode === "Review") {
      const action =
        node.getAttribute("aria-checked") === "true"
          ? "Turn off "
          : node.getAttribute("aria-checked") === "false"
            ? "Turn on "
            : "Activate ";
      return prepare(choice, action + entry.name + " in " + choice.title);
    }
    pick(choice);
    if (node instanceof HTMLSelectElement)
      return (
        entry.name +
        ". " +
        Array.from(node.options)
          .slice(0, 8)
          .map((o, i) => i + 1 + ". " + spokenText(o.label))
          .join(". ") +
        ". Say pick option and its number."
      );
    return entry.name + ". Say set field to followed by the new value or clear field.";
  };
  const stage = (value: string, option = false) => {
    if (!selected) return "Choose an editable control first.";
    const node = selected.entry.node;
    if (!fieldNode(node) || !fresh(selected)) return changed();
    if (node instanceof HTMLSelectElement) {
      const byName = Array.from(node.options).filter(
        (option) => normalizeSpeech(option.label) === normalizeSpeech(value),
      );
      const item =
        node.options[indexOfSpoken(value)] ?? (byName.length === 1 ? byName[0] : undefined);
      if (!option || !item || item.matches(":disabled")) return "Pick an available option number.";
      return prepare(
        selected,
        "Set " + selected.entry.name + " to " + spokenText(item.label),
        item.value,
      );
    }
    if (option) return "Choose a list first.";
    if (
      node instanceof HTMLInputElement &&
      ["range", "number", "time", "date", "datetime-local"].includes(node.type)
    )
      value = value.replace(/[.!?]+$/, "").replace(/ percent$|%$/, "");
    const error = validValue(node, value);
    if (error) return error;
    return prepare(
      selected,
      value ? "Set " + selected.entry.name + " to " + value : "Clear " + selected.entry.name,
      value,
    );
  };
  const move = (delta: number) => {
    const next = page + delta;
    if (next < 0 || next * pageSize >= list.length) return "No more controls.";
    reset();
    setPage(next);
    return describe(list, next);
  };
  const hide = () => {
    reset();
    setList([]);
    return "Controls hidden.";
  };
  const close = () => {
    if (
      dialog?.matches(
        '[data-slot="select-popup"],[data-slot="combobox-popup"],[data-slot="menu-popup"]',
      ) &&
      activeDialog() === dialog
    ) {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      return "Dismissal requested.";
    }
    const closeButton = dialog?.querySelector<HTMLElement>(
      ':scope > button[aria-label="Close"],[data-slot="dialog-close"],[data-slot="popover-close"],button[aria-label="Close the theme editor"]',
    );
    if (
      !closeButton ||
      closeButton.matches(":disabled,[aria-disabled=true]") ||
      activeDialog() !== dialog
    )
      return "Review the dialog options first.";
    closeButton.click();
    return "Dismissal requested.";
  };

  useLayoutEffect(() => {
    if (!guide) return;
    const node = guide.node;
    const close = () => point(null);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    node.scrollIntoView({ block: "center", inline: "nearest" });
    node.setAttribute("data-orbit-guided", "true");
    const timer = setTimeout(close, 12000);
    const observer = new MutationObserver(() => {
      if (
        !node.isConnected ||
        !node.getClientRects().length ||
        activeDialog() !== dialog ||
        !root().contains(node) ||
        node.closest("[hidden],[inert],[aria-hidden=true]")
      )
        close();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label", "hidden", "inert", "aria-hidden"],
    });
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pointerdown", close, true);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      node.removeAttribute("data-orbit-guided");
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pointerdown", close, true);
    };
  }, [guide, dialog, href]);
  function guideTo(q: string) {
    if (!q.trim() || dialog !== activeDialog()) return "Name a visible control.";
    const matches = controls(root()).filter(
      (r) =>
        normalizeSpeech(r.name).includes(normalizeSpeech(q)) &&
        !r.node.closest("article,iframe,pre,[contenteditable],[data-message-id]"),
    );
    const exact = matches.filter((r) => normalizeSpeech(r.name) === normalizeSpeech(q));
    const entry = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
    point(null);
    if (!entry) return matches.length ? show(q) : "No matching control here.";
    reset();
    setList([]);
    point(entry);
    return (
      entry.name +
      ". Highlighted. " +
      (entry.disabled
        ? "Currently unavailable."
        : privateField(entry.node, entry.name)
          ? "Complete this field manually."
          : "No changes made.")
    );
  }
  useVoiceActions([
    { phrases: ["point to"], prefix: "point to", run: guideTo },
    { phrases: ["highlight control"], prefix: "highlight control", run: guideTo },
    {
      phrases: ["hide guidance"],
      run: () => {
        point(null);
        return "Guidance hidden.";
      },
    },
    {
      phrases: ["show controls", "read controls", "show dialog controls", "read settings"],
      run: () => show(),
    },
    { phrases: ["find control"], prefix: "find control", run: (q) => show(q) },
    { phrases: ["find setting"], prefix: "find setting", run: (q) => show(q) },
    { phrases: ["focus control"], prefix: "focus control", run: (q) => select(q) },
    { phrases: ["choose control"], prefix: "choose control", run: (q) => select(q, true) },
    {
      phrases: ["read form errors", "read validation errors"],
      run: () => {
        const fields = controls(root()).filter((e) =>
          e.node.matches("[aria-invalid=true],:invalid"),
        );
        const errors = Array.from(root().querySelectorAll<HTMLElement>('[role="alert"]'))
          .filter(
            (el) =>
              el.getClientRects().length &&
              !el.closest("[data-screen-voice],[hidden],[inert],[aria-hidden=true]"),
          )
          .map((el) => spokenText(el.innerText).slice(0, 150));
        return (
          [...new Set([...fields.map((e) => e.name), ...errors])].join(". ") ||
          "No visible validation errors."
        );
      },
    },
    ...(selected
      ? [
          {
            phrases: ["set field to"],
            prefix: "set field to",
            run: (v: string) => (v ? stage(v) : "Provide a value."),
          },
          {
            phrases: ["read field"],
            run: () => {
              if (!fresh(selected)) return changed();
              const field = selected.entry.node;
              return fieldNode(field) &&
                !privateField(field, selected.entry.name) &&
                (field instanceof HTMLSelectElement ||
                  ["range", "number", "time", "date", "datetime-local"].includes(field.type))
                ? selected.entry.name +
                    ". " +
                    (spokenText(fieldText(field)).slice(0, 240) || "Empty.")
                : "Read this field on screen.";
            },
          },
          { phrases: ["clear field"], run: () => stage("") },
          { phrases: ["pick option"], prefix: "pick option", run: (v: string) => stage(v, true) },
        ]
      : []),
    ...(review ? [{ phrases: ["confirm control"], prefix: "confirm control", run: confirm }] : []),
    ...(selected || review
      ? [
          {
            phrases: ["cancel control"],
            run: () => {
              reset();
              return "Canceled.";
            },
          },
        ]
      : []),
    ...(dialog
      ? [
          { phrases: ["close dialog", "dismiss dialog",...(macDesktop?["close this dialog"]:[])], run: close },
          {
            phrases: ["read dialog"],
            run: () =>
              spokenText(
                dialog.querySelector('h1,h2,[data-slot$="-title"]')?.textContent ?? "Dialog",
              ) +
              ". " +
              show(),
          },
        ]
      : []),
    ...(list.length
      ? [
          {
            phrases: ["control page"],
            prefix: "control page",
            run: (v: string) => {
              const next = indexOfSpoken(v);
              return next >= 0 && next * pageSize < list.length
                ? move(next - page)
                : "Choose a page from one to " + Math.ceil(list.length / pageSize);
            },
          },
          { phrases: ["next controls"], run: () => move(1) },
          { phrases: ["previous controls"], run: () => move(-1) },
          { phrases: ["hide controls"], run: hide },
        ]
      : []),
  ]);
  // Dialogs scope spoken actions, but only a requested list needs a visual panel.
  if (!runtime || replayActive() || !list.length) return null;
  const popup = dialog?.matches(
    '[data-slot="select-popup"],[data-slot="combobox-popup"],[data-slot="menu-popup"]',
  );
  return createPortal(
    <section
      data-screen-voice=""
      aria-label="Speech shortcuts"
      onKeyDown={(event) => {
        if (event.key !== "Escape") event.stopPropagation();
      }}
      className={
        popup
          ? "relative z-50 flex min-w-48 max-w-[80vw] flex-col gap-1 rounded-lg border bg-popover p-2 text-xs text-popover-foreground shadow-lg"
          : dialog?.hasAttribute("data-app-modal")
            ? "absolute bottom-2 right-2 z-50 flex max-w-[90%] flex-col gap-1 rounded-lg border bg-popover p-1 text-xs shadow-lg"
            : dialog
              ? "sticky bottom-0 z-20 flex shrink-0 flex-col gap-1 border-t bg-popover p-2 text-xs"
              : "fixed bottom-20 right-3 z-50 flex w-80 max-w-[92vw] flex-col gap-1 rounded-xl border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
      }
    >
      <button type="button" className="self-end p-2" onClick={hide}>
        Hide controls
      </button>
      {review ? (
        <div role="status" className="max-h-36 overflow-auto break-words rounded border p-2">
          <p>{review.summary}</p>
          <button
            type="button"
            className="p-2 font-semibold"
            onClick={() => setMessage(confirm(String(review.number)))}
          >
            Confirm control {review.number}
          </button>
          <button type="button" className="p-2" onClick={reset}>
            Cancel
          </button>
        </div>
      ) : selected ? (
        <div className="max-h-48 overflow-auto">
          <strong>{selected.entry.name}</strong>
          {selected.entry.node instanceof HTMLSelectElement ? (
            <>
              <p>Say “pick option” and its number.</p>
              {Array.from(selected.entry.node.options).map((o, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={o.matches(":disabled")}
                  onClick={() => setMessage(stage(String(i + 1), true))}
                  className="block w-full border-t p-2 text-left"
                >
                  {i + 1} · {spokenText(o.label)}
                </button>
              ))}
            </>
          ) : (
            <p>Say “set field to” followed by a value, or “clear field”.</p>
          )}
          <button type="button" className="p-2" onClick={reset}>
            Cancel
          </button>
        </div>
      ) : null}
      {list.length > 0 && !selected && !review && (
        <div className="max-h-[32dvh] overflow-y-auto">
          <p className="py-1 text-muted-foreground">
            Say “focus control {start + 1}” or “choose control {start + 1}”
          </p>
          {visible.map((e, i) => (
            <button
              key={start + i}
              type="button"
              className="block w-full truncate border-t py-2 text-left"
              onClick={() => setMessage(select(String(start + i + 1), true))}
            >
              <span className="float-right pl-2 text-muted-foreground">
                {e.disabled ? "" : e.mode}
              </span>
              {start + i + 1} · {e.label}
            </button>
          ))}
          <div className="flex justify-between">
            <button type="button" disabled={!page} onClick={() => move(-1)}>
              Previous
            </button>
            {page + 1} / {Math.ceil(list.length / pageSize)}
            <button
              type="button"
              disabled={start + pageSize >= list.length}
              onClick={() => move(1)}
            >
              Next
            </button>
          </div>
        </div>
      )}
      {message && !review && (
        <span role="status" className="max-h-20 overflow-auto break-words">
          {message}
        </span>
      )}
    </section>,
    (popup ? dialog?.parentElement : dialog) ?? document.body,
  );
}
