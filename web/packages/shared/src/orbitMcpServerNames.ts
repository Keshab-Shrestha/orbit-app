/** Ids of Orbit's MCP servers, and the ids that earlier builds used. Read old ids, write new ones. */
export const ORBIT_MCP_SERVER_NAME = "orbit";
export const ORBIT_MCP_DIRECT_SERVER_NAME = "orbit-direct";
export const ORBIT_MCP_TOOL_PREFIX = `mcp__${ORBIT_MCP_SERVER_NAME}__`;

// Earlier builds named the server "orbit-code" (ADR-022). Saved threads and old agent configs keep it.
export const LEGACY_ORBIT_MCP_SERVER_NAME = "orbit-code";
export const LEGACY_ORBIT_MCP_DIRECT_SERVER_NAME = "orbit-code-direct";
export const LEGACY_ORBIT_MCP_TOOL_PREFIX = `mcp__${LEGACY_ORBIT_MCP_SERVER_NAME}__`;

/** True for a tool name from this build or from an earlier build. */
export const isOrbitMcpToolName = (name: string): boolean =>
  name.startsWith(ORBIT_MCP_TOOL_PREFIX) || name.startsWith(LEGACY_ORBIT_MCP_TOOL_PREFIX);

/** Maps an old Orbit tool name to the current one. Other names pass through. */
export const migrateOrbitMcpToolName = (name: string): string =>
  name.startsWith(LEGACY_ORBIT_MCP_TOOL_PREFIX)
    ? ORBIT_MCP_TOOL_PREFIX + name.slice(LEGACY_ORBIT_MCP_TOOL_PREFIX.length)
    : name;

/** Maps an old Orbit server id to the current one. Other ids pass through. */
export const migrateOrbitMcpServerName = (server: string): string =>
  server === LEGACY_ORBIT_MCP_SERVER_NAME
    ? ORBIT_MCP_SERVER_NAME
    : server === LEGACY_ORBIT_MCP_DIRECT_SERVER_NAME
      ? ORBIT_MCP_DIRECT_SERVER_NAME
      : server;
