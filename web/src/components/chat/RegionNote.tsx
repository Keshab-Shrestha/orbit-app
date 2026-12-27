import { runUiTask } from "~/lib/runUiTask";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Scan } from "lucide-react";
import { toastManager } from "../ui/toast";

type Markable = HTMLImageElement | HTMLCanvasElement | HTMLIFrameElement;
type Box = { left: number; top: number; width: number; height: number };
type Pick = { el: Markable; frame: Box; startX: number; startY: number; box: Box };
const percent = (value: number) => Math.round(value * 1000) / 10 + "%";
function description(pick: Pick) {
  const { frame: r, box: b, el } = pick;
  const title = (el.getAttribute("aria-label") || el.title || el.getAttribute("alt") || "")
    .replace(/[\r\n\[\]]/gu, " ")
    .slice(0, 80);
  return [
    el.dataset.orbitMarkable,
    title,
    "from top left",
    "x " + percent((b.left - r.left) / r.width),
    "y " + percent((b.top - r.top) / r.height),
    "width " + percent(b.width / r.width),
    "height " + percent(b.height / r.height),
  ]
    .filter(Boolean)
    .join(" · ");
}
function crop({ el, frame: r, box: b }: Pick): Promise<File | null> {
  if (el instanceof HTMLIFrameElement) return Promise.resolve(null);
  const w = el instanceof HTMLImageElement ? el.naturalWidth : el.width;
  const h = el instanceof HTMLImageElement ? el.naturalHeight : el.height;
  if (!w || !h) return Promise.resolve(null);
  const sw = (b.width * w) / r.width,
    sh = (b.height * h) / r.height;
  const zoom = Math.min(1, 1800 / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * zoom));
  canvas.height = Math.max(1, Math.round(sh * zoom));
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  try {
    ctx.drawImage(
      el,
      ((b.left - r.left) * w) / r.width,
      ((b.top - r.top) * h) / r.height,
      sw,
      sh,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return new Promise((resolve) =>
      canvas.toBlob(
        (blob) =>
          resolve(blob ? new File([blob], "selected-region.png", { type: "image/png" }) : null),
        "image/png",
      ),
    );
  } catch {
    return Promise.resolve(null);
  }
}
const clamp = (x: number, start: number, length: number) =>
  Math.max(start, Math.min(start + length, x));
function locate(layer: HTMLElement, x: number, y: number): Markable | undefined {
  layer.style.pointerEvents = "none";
  const hits = document.elementsFromPoint(x, y);
  layer.style.pointerEvents = "";
  const hit = hits[0];
  const media = hits.find((e) => e.hasAttribute("data-orbit-markable"));
  if (!media || media.closest("[data-side-chat-pane]")) return;
  if (
    hit !== media &&
    !hit?.closest("[data-pdf-text-layer]") &&
    !hit?.matches(".orbit-mosaic") &&
    !hit?.contains(media)
  )
    return;
  if (
    media instanceof HTMLImageElement ||
    media instanceof HTMLCanvasElement ||
    media instanceof HTMLIFrameElement
  )
    return media;
}
export function RegionNote({
  insert,
  attach,
}: {
  insert: (text: string) => boolean;
  attach: (files: File[]) => Promise<boolean>;
}) {
  const [active, show] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const [pick, select] = useState<Pick | null>(null);
  const [editing, edit] = useState(false);
  const [text, note] = useState("");
  const [saving, busy] = useState(false);
  const [error, warn] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const reset = () => {
    generation.current++;
    show(false);
    select(null);
    edit(false);
    note("");
    warn("");
    busy(false);
  };
  function open() {
    if (!document.querySelector("[data-orbit-markable]")) {
      toastManager.add({ title: "Open an image, PDF or HTML preview to mark a region." });
      return;
    }
    show(true);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.repeat) return;
      if (e.key === "Escape" && active) {
        e.preventDefault();
        e.stopPropagation();
        reset();
        return;
      }
      if (e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyC" && !active) {
        if (!trigger.current?.getClientRects().length) return;
        if (
          trigger.current.closest("[inert],[aria-hidden=true]") &&
          !document.querySelector("dialog[open] [data-orbit-markable]")
        )
          return;
        if ((e.target as HTMLElement | null)?.closest?.(".xterm,[data-side-chat-pane],.cm-editor"))
          return;
        if (!document.querySelector("[data-orbit-markable]")) return;
        e.preventDefault();
        e.stopPropagation();
        open();
      }
    }
    window.addEventListener("keydown", key, true);
    if (active) {
      window.addEventListener("resize", reset);
      overlay.current?.focus({ preventScroll: true });
    }
    return () => {
      generation.current++;
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", reset);
    };
  }, [active]);
  async function save() {
    if (!pick || saving) return;
    const id = ++generation.current;
    busy(true);
    await runUiTask(async () => {
      const r = pick.el.getBoundingClientRect();
      if (
        !pick.el.isConnected ||
        ["top", "left", "width", "height"].some(
          (k) => Math.abs(r[k as keyof Box] - pick.frame[k as keyof Box]) > 1,
        )
      ) {
        warn("The preview moved. Select the area again.");
        edit(false);
        select(null);
        return;
      }
      const image = await crop(pick);
      if (id !== generation.current) return;
      if (!insert("[" + description(pick) + "] " + text.trim() + " ")) {
        warn("Composer unavailable. Try again.");
        return;
      }
      if (image) {
        const attached = await attach([image]);
        if (id === generation.current && !attached)
          toastManager.add({ title: "Note added. The image could not be attached." });
      } else
        toastManager.add({
          title: "Added the note with relative coordinates. This preview cannot be copied.",
        });
      if (id === generation.current) reset();
    }, () => {
      if (id === generation.current) {
        toastManager.add({ title: "Could not attach the selection. Check the draft." });
        reset();
      }
    }, () => {
      if (id === generation.current) busy(false);
    });
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label="Mark a preview region"
        title="Mark a preview region (⌥⌘C)"
        className="orbit-region-trigger"
        onClick={open}
      >
        <Scan className="size-4" />
      </button>
      {active &&
        createPortal(
          <div
            ref={overlay}
            tabIndex={-1}
            className="orbit-region-layer"
            role="dialog"
            aria-label="Mark a preview region"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key !== "Tab") return;
              const controls = Array.from(
                e.currentTarget.querySelectorAll<HTMLElement>("button:enabled,textarea"),
              );
              const index = controls.indexOf(document.activeElement as HTMLElement);
              if (index < 0 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
                e.preventDefault();
                (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
              }
            }}
            onWheel={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              if (saving || e.button !== 0 || e.target !== e.currentTarget) return;
              const el = locate(e.currentTarget, e.clientX, e.clientY);
              if (!el) {
                warn("Start inside the image or preview.");
                return;
              }
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              const frame = el.getBoundingClientRect();
              warn("");
              edit(false);
              select({
                el,
                frame,
                startX: e.clientX,
                startY: e.clientY,
                box: { left: e.clientX, top: e.clientY, width: 0, height: 0 },
              });
            }}
            onPointerMove={(e) => {
              if (!pick || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const { frame: r, startX: a, startY: b } = pick;
              const x = clamp(e.clientX, r.left, r.width),
                y = clamp(e.clientY, r.top, r.height);
              select({
                ...pick,
                box: {
                  left: Math.min(a, x),
                  top: Math.min(b, y),
                  width: Math.abs(x - a),
                  height: Math.abs(y - b),
                },
              });
            }}
            onPointerCancel={() => {
              select(null);
              edit(false);
            }}
            onPointerUp={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              if (!pick || pick.box.width < 5 || pick.box.height < 5) {
                select(null);
                return;
              }
              edit(true);
            }}
          >
            {pick && <div className="orbit-region-box" style={pick.box} />}
            <div
              className="orbit-region-controls"
              style={
                pick && editing
                  ? {
                      top:
                        pick.box.top > 175
                          ? pick.box.top - 149
                          : Math.min(innerHeight - 160, pick.box.top + pick.box.height + 10),
                      left: clamp(pick.box.left, 8, Math.max(0, innerWidth - 334)),
                    }
                  : undefined
              }
            >
              {editing ? (
                <textarea
                  aria-label="Region note"
                  autoFocus
                  value={text}
                  onChange={(e) => note(e.target.value)}
                  placeholder="What should change here?"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void save();
                    }
                  }}
                />
              ) : (
                <span>Drag over an image, PDF or HTML preview.</span>
              )}
              {!!error && <span role="alert">{error}</span>}
              <div className="flex justify-end gap-3">
                <button type="button" onClick={reset}>
                  Cancel
                </button>
                {editing && (
                  <button
                    type="button"
                    className="font-semibold text-[var(--orbit-live)]"
                    disabled={saving}
                    onClick={() => void save()}
                  >
                    Add to draft
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.querySelector<HTMLElement>("dialog[open]") ?? document.body,
        )}
    </>
  );
}
