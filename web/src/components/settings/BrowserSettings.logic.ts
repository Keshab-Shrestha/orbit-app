// Orbit.app is a Tauri window, so `window.desktopBridge` (the old Electron preload) never exists.
// The agent browser runs headless in the sidecar and works in every client. The parts below
// need a native webview that Orbit does not have yet.

export const BROWSER_NATIVE_MISSING_MESSAGE =
  "Not available in Orbit yet. These options need the built-in browser window, and Orbit.app does not have one. Agents use the headless browser in the Orbit server instead.";

export const BROWSER_COOKIE_IMPORT_MISSING_MESSAGE =
  "Cookie import is not available in Orbit yet. It needs the built-in browser window.";

export function browserNativeMissingMessage(hasNativeBrowser: boolean): string | undefined {
  return hasNativeBrowser ? undefined : BROWSER_NATIVE_MISSING_MESSAGE;
}
