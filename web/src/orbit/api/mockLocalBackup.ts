import type { OrbitApi } from "./orbitApi";
import { LOCAL_BACKUP_DEFAULT_URL, localBackupFixture } from "./fixtures/localBackup";
import type { LocalBackupConfigInput, LocalBackupState } from "./localBackupTypes";
import type { MockBus } from "./mockBus";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_TIMEOUT_SECONDS = 600;
const SERVER_DOWN = "The server did not answer.";

function validate(input: LocalBackupConfigInput): void {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error("Orbit: the address is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Orbit: the address must start with http:// or https://.");
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error("Orbit: only a loopback address is allowed (127.0.0.1, localhost or [::1]).");
  }
  if (input.model.trim() === "") throw new Error("Orbit: write the model name.");
  if (!Number.isInteger(input.timeoutSeconds) || input.timeoutSeconds < 1 || input.timeoutSeconds > MAX_TIMEOUT_SECONDS) {
    throw new Error(`Orbit: the timeout is a whole number from 1 to ${MAX_TIMEOUT_SECONDS} seconds.`);
  }
}

/**
 * The mock local server. It answers only when the saved URL is the default one.
 * The key stays in memory here. The real app keeps it in the Keychain.
 */
export function createLocalBackupMock(bus: MockBus, delayMs: number): OrbitApi["localBackup"] {
  let state: LocalBackupState = structuredClone(localBackupFixture);
  let key: string | null = null;
  let turnCount = 0;

  const set = (next: LocalBackupState): LocalBackupState => {
    state = next;
    bus.emit({ area: "localBackup", type: "updated" });
    return state;
  };
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  const answers = () => state.config.url === LOCAL_BACKUP_DEFAULT_URL;
  const turn = (role: "user" | "assistant", content: string) => ({ id: `lb-${++turnCount}`, role, content });

  return {
    status: async () => ({ available: true }),
    get: async () => state,
    async save(input) {
      validate(input);
      if (input.key !== undefined) key = input.key === "" ? null : input.key;
      const { url, model, timeoutSeconds } = input;
      return set({
        config: { url: url.trim(), model: model.trim(), timeoutSeconds, hasKey: key !== null },
        check: "unchecked",
        messages: [],
        usage: null,
      });
    },
    async check() {
      await wait();
      return set({ ...state, check: answers() ? "reachable" : "unreachable" });
    },
    async send(text) {
      const body = text.trim();
      if (body === "") throw new Error("Orbit: write a message first.");
      await wait();
      if (!answers() || body.includes("[fail]")) {
        set({ ...state, check: "unreachable" });
        throw new Error(SERVER_DOWN);
      }
      const words = body.split(/\s+/).length;
      return set({
        ...state,
        check: "reachable",
        messages: [
          ...state.messages,
          turn("user", body),
          turn("assistant", `This is a fixed answer from the mock server. Your message had ${words} word${words === 1 ? "" : "s"}.`),
        ],
        usage: { durationMs: 850, inputTokens: 20 + words * 2, outputTokens: 24 },
      });
    },
    async clear() {
      return set({ ...state, messages: [], usage: null });
    },
  };
}
