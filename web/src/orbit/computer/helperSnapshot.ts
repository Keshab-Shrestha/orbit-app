import type { ComputerChannelState } from "./computerChannel";

// Mirror only connection health from the existing host. No new socket,
// session ID, window title, step content, or approval capability.
export function helperHealth(state:ComputerChannelState) {
  if (state.connection !== "open") return "Connection "+state.connection;
  if (!state.status) return "Awaiting status";
  if (state.card || state.status.activeSession?.phase === "awaiting_start") return "Review on Mac";
  if (state.status.activeSession) return "Active";
  if (!state.status.enabled) return "Disabled";
  if (!state.status.helper) return "Unreported";
  return state.status.helper.available ? "Connected" : "Offline";
}
let health = "Unreported";
const listeners = new Set<()=>void>();
export function publishHelperHealth(value:string) {
  if (value===health) return;
  health=value;
  listeners.forEach(fn=>fn());
}
export const readHelperHealth=()=>health;
export function subscribeHelperHealth(fn:()=>void) {
  listeners.add(fn);
  return ()=>{listeners.delete(fn);};
}
