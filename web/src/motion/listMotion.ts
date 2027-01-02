import { useEffect, type RefObject } from "react";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SLIDE_MS = 260;
const ENTER_MS = 220;
/** A long list costs a layout read for each row. It changes without motion. */
const MAX_ROWS = 80;

interface Place {
  readonly x: number;
  readonly y: number;
}

function placeIn(list: HTMLElement, row: HTMLElement): Place {
  if (row.offsetParent === list) return { x: row.offsetLeft, y: row.offsetTop };
  return { x: row.offsetLeft - list.offsetLeft, y: row.offsetTop - list.offsetTop };
}

/** How far a slide that still runs holds the row from its place. */
function slideLeft(row: HTMLElement): Place {
  const { m41, m42 } = new DOMMatrixReadOnly(getComputedStyle(row).transform);
  return { x: m41, y: m42 };
}

/**
 * Rows of a list come in and slide to a new place. They do not jump.
 * A row that moves again starts from where it is. Offsets are relative to the list, because the page
 * animation changes the offset parent of the rows.
 * The times and the curve are from J3 Code (MIT), `mouvementFil.ts`.
 */
export function useListMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = root.current;
    if (!page) return;
    const places = new WeakMap<Element, Place>();
    const slides = new WeakMap<Element, Animation>();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const rows = (list: Element) => {
      const found = [...list.children].filter((row) => row instanceof HTMLElement);
      return found.length > MAX_ROWS ? [] : found;
    };
    const read = (list: Element) => {
      if (!(list instanceof HTMLElement)) return;
      for (const row of rows(list)) places.set(row, placeIn(list, row));
    };
    // A row that opens or a window that changes moves rows without a new row. Only the places change then.
    const sizes = new ResizeObserver((entries) => {
      for (const { target } of entries) read(target);
    });
    const watch = (node: Element) => {
      const lists = [...node.querySelectorAll("ul, ol")];
      if (node.matches("ul, ol")) lists.push(node);
      for (const list of lists) sizes.observe(list);
    };
    const move = (list: Element) => {
      if (!(list instanceof HTMLElement)) return;
      const now = rows(list).map((row) => ({ row, ...placeIn(list, row) }));
      for (const { row, x, y } of now) {
        const before = places.get(row);
        places.set(row, { x, y });
        if (reduced.matches || document.hidden) continue;
        if (!before) {
          row.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], {
            duration: ENTER_MS,
            easing: EASE,
          });
        } else if (before.x !== x || before.y !== y) {
          const running = slides.get(row);
          const left = running?.playState === "running" ? slideLeft(row) : { x: 0, y: 0 };
          running?.cancel();
          slides.set(
            row,
            row.animate(
              [
                { transform: `translate(${before.x - x + left.x}px, ${before.y - y + left.y}px)` },
                { transform: "none" },
              ],
              { duration: SLIDE_MS, easing: EASE },
            ),
          );
        }
      }
    };
    const changes = new MutationObserver((records) => {
      const changed = new Set<Element>();
      for (const { target, addedNodes } of records) {
        if (target instanceof Element && target.matches("ul, ol")) changed.add(target);
        for (const node of addedNodes) if (node instanceof Element) watch(node);
      }
      for (const list of changed) move(list);
    });
    watch(page);
    changes.observe(page, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      sizes.disconnect();
    };
  }, [root]);
}
