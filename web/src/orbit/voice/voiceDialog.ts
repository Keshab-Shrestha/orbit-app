// Expanded voice is itself a dialog. It may not mask another pending dialog.
export function blockingVoiceDialog() {
  return Array.from(document.querySelectorAll('[role="alertdialog"], [aria-modal="true"]')).some(
    (dialog) => !dialog.closest("[data-slot^=toast-]") && !dialog.querySelector("[data-orbit-voice-controls]"),
  );
}

export function activeDialog(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  // Base UI mounts option lists in a separate portal and may hide the parent
  // dialog from accessibility while the list is open.
  if (
    document.querySelector(
      '[data-app-modal],[data-slot="sheet-popup"]:not([data-voice-sheet]),[data-slot="dialog-popup"],[data-settings-page-scroll]',
    )
  ) {
    const popup = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-slot="select-popup"],[data-slot="combobox-popup"],[data-slot="menu-popup"]',
      ),
    )
      .reverse()
      .find(
        (el) =>
          !el.closest("[data-slot^=toast-],[hidden],[inert],[aria-hidden=true],[data-ending-style]") &&
          el.getClientRects().length,
      );
    if (popup) return popup;
  }
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]',
      ),
    )
      .reverse()
      .find(
        (el) =>
          !el.closest("[data-slot^=toast-],[data-voice-sheet],[inert],[aria-hidden=true],[data-ending-style]") &&
          !el.querySelector("[data-orbit-voice-controls]") &&
          el.getClientRects().length > 0,
      ) ?? null
  );
}
