// The computer socket path and the launch token come on the stdin bootstrap line (ADR-040), never in
// the environment: the initial environment block of a process stays readable by any process of the
// same user. `setComputerConfig` keeps them in memory only. Nothing here logs a value.

// Keys of the old env delivery (ADR-037). Nothing reads them now; they are deleted so no child inherits one.
export const COMPUTER_ENV_KEYS = ["ORBIT_COMPUTER_SOCKET", "ORBIT_COMPUTER_TOKEN"] as const;

export interface ComputerConfig {
  readonly socketPath: string;
  readonly token: string;
}

/** A copy of `env` without the computer keys. For a child that gets an explicit env. */
export const withoutComputerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const copy: NodeJS.ProcessEnv = { ...env };
  for (const key of COMPUTER_ENV_KEYS) delete copy[key];
  return copy;
};

/** Deletes the computer keys from `env`. It never reads them. */
export const scrubComputerEnv = (env: NodeJS.ProcessEnv = process.env): void => {
  for (const key of COMPUTER_ENV_KEYS) delete env[key];
};

let current: ComputerConfig | undefined;

/** Keeps the bootstrap values in memory. A missing or empty value means no computer tools. */
export const setComputerConfig = (socketPath?: string, token?: string): ComputerConfig | undefined => {
  const path = socketPath?.trim();
  const secret = token?.trim();
  current = path && secret ? { socketPath: path, token: secret } : undefined;
  return current;
};

/** The config, or `undefined` when the bootstrap gave none. */
export const computerConfig = (): ComputerConfig | undefined => current;

/** Tests only. */
export const resetComputerEnvForTest = (): void => {
  current = undefined;
};
