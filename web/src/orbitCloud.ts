import { parseOrbitCloudFlag } from "@orbit/shared/orbitCloud";

/**
 * True only when the build sets ORBIT_CLOUD=1. Off by default: the hosted Orbit account,
 * tunnels, relay and plans do not exist yet (ADR-021). Every cloud surface reads this.
 */
export function isOrbitCloudEnabled(raw: string | undefined = import.meta.env.ORBIT_CLOUD): boolean {
  return parseOrbitCloudFlag(raw);
}
