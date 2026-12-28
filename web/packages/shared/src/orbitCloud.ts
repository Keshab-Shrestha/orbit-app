/**
 * The one switch for the Orbit cloud features (hosted account, tunnels, relay, plans).
 * Off by default. ORBIT_CLOUD=1 (or "true") turns it on. See ADR-021.
 */
export function parseOrbitCloudFlag(raw: string | undefined | null): boolean {
  const value = raw?.trim().toLowerCase();
  return value === "1" || value === "true";
}
