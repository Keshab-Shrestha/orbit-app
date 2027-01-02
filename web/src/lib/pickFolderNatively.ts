// ADR-139. The native folder dialog of Orbit, by the proxy: `POST /orbit/api/dialog/folder`. The app is a Tauri window and has no
// `window.desktopBridge`, so `localApi.dialogs.pickFolder` has nothing to call there.

/** The folder of an answer from the proxy, or null when the owner cancelled or the answer has no folder. */
export function folderFromAnswer(answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null || !("path" in answer)) return null;
  const { path } = answer;
  return typeof path === "string" && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ? path : null;
}

/** Shows the system folder dialog. It resolves with the chosen folder, or null on Cancel. It rejects when the dialog cannot open. */
export async function pickFolderNatively(): Promise<string | null> {
  const response = await fetch("/orbit/api/dialog/folder", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error("The folder dialog could not open.");
  return folderFromAnswer(await response.json());
}
