/** Pure text of the chats pane toggle in the chat header (ADR-020). */
export function chatPaneToggleLabel(paneOpen: boolean, shortcut: string | null): string {
  const base = paneOpen ? "Close chats panel" : "Open chats panel";
  return shortcut ? `${base} (${shortcut})` : base;
}
