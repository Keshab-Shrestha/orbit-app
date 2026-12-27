// Synara's composerPickerStyles, KanbanCardView, and settingsPanelStyles.
// Used across Orbit workflows, task cards, and agent rows.
export const COMPOSER_SURFACE_SHADOW_CLASS_NAME =
  "shadow-[0_4px_18px_-6px_color-mix(in_srgb,var(--foreground)_7%,transparent)] dark:shadow-[0_6px_24px_-10px_rgba(0,0,0,0.30)]";

export const RAISED_CARD_CLASS_NAME =
  `rounded-xl border border-[var(--surface-border)] bg-card bg-linear-to-b from-foreground/[0.012] to-transparent ${COMPOSER_SURFACE_SHADOW_CLASS_NAME}`;

export const KANBAN_CARD_CLASS_NAME =
  `flex w-full flex-col gap-1.5 px-3 py-(--app-density-settings-row-padding-y) text-left transition-colors hover:bg-card focus-within:ring-1 focus-within:ring-ring ${RAISED_CARD_CLASS_NAME}`;

export const SETTINGS_CARD_ROW_CLASS_NAME =
  "px-3 py-[var(--app-density-settings-row-padding-y,0.625rem)]";

export const SELECTABLE_ROW_CLASS_NAME =
  "rounded-lg text-left outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-[var(--color-background-button-secondary)] aria-selected:bg-[var(--color-background-button-secondary)]";
