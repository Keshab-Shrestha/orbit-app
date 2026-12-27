import type { ClaudeSettings, ResolvedProviderInstanceEnvironment } from "@orbit/contracts";

// These make an instance use an API key, a gateway or another config directory, not `claude auth login`.
const CUSTOM_ACCOUNT_VARIABLES = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CONFIG_DIR",
]);

/** True only for the default Claude account: no custom home and no API-key style variable. */
export const claudeCanSignInInApp = (
  config: Pick<ClaudeSettings, "homePath">,
  environment: ResolvedProviderInstanceEnvironment | undefined,
): boolean =>
  config.homePath.trim() === "" &&
  !(environment ?? []).some((variable) => CUSTOM_ACCOUNT_VARIABLES.has(variable.name));
