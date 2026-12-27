import type { LocalBackupState } from "../localBackupTypes";

/** The one address that the mock server answers on. */
export const LOCAL_BACKUP_DEFAULT_URL = "http://127.0.0.1:11434/v1";

export const localBackupFixture: LocalBackupState = {
  config: {
    url: LOCAL_BACKUP_DEFAULT_URL,
    model: "cedar/fixture:tiny",
    timeoutSeconds: 60,
    hasKey: false,
  },
  check: "unchecked",
  messages: [],
  usage: null,
};
