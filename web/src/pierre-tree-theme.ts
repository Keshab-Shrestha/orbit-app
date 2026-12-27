import type { CSSProperties } from "react";

export const PIERRE_TREE_UNSAFE_CSS = `
  :host {
    --trees-bg-override: transparent;
    --trees-selected-bg-override: color-mix(in srgb, currentColor 12%, transparent);
    --trees-hover-bg-override: color-mix(in srgb, currentColor 7%, transparent);
    --trees-border-color-override: color-mix(in srgb, currentColor 14%, transparent);
    --trees-font-family-override: var(--font-sans);
    --trees-font-size-override: max(12px, 0.85rem);
  }
  [data-truncate-content='visible'] { overflow: hidden; text-overflow: ellipsis; }
  [data-truncate-marker] { display: none; }
  button[data-type='item'], button[data-type='item']::before { border-radius: var(--radius-md); }
  svg[data-icon-name='orbit-tree-icon-loading'] { opacity: 0.6; }
  button[data-item-selected]::before {
    box-shadow: inset 2px 0 0 var(--trees-accent);
    background: color-mix(in srgb, var(--trees-accent) 12%, transparent);
  }
  button[data-item-type="folder"][aria-expanded="true"] { font-weight: 560; }
  button[data-item-parent-path] { border-inline-start: 1px solid color-mix(in srgb, currentColor 12%, transparent); }
  @keyframes orbit-branch-in { from { opacity: .25; translate: -4px 0; } }
  @media (prefers-reduced-motion: no-preference) {
    button[data-type="item"]::before { transition: background-color .16s, box-shadow .16s; }
    button[data-item-parent-path]:not([data-item-parked]) { animation: orbit-branch-in .16s ease-out; }
    button[data-type="item"] svg { transition: transform .18s ease; }

    svg[data-icon-name='orbit-tree-icon-loading'] { animation: orbit-tree-spin 1s linear infinite; }
  }
  @keyframes orbit-tree-spin { to { transform: rotate(360deg); } }
`;

export function pierreTreeStyle(colorScheme: "light" | "dark"): CSSProperties {
  return {
    colorScheme,
    ["--trees-fg-override" as string]: "var(--contrast-foreground)",
  };
}
