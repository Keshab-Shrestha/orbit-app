// The window's preferences as a file (`~/.orbit/preferences.json`). Keys are `orbit:` + [A-Za-z0-9:_.-]; a value is the string that
// local storage holds (at most 65536 characters). The file wins over local storage. Matches the Preferences contract (REST /preferences).

export const PREFERENCE_VALUE_MAX = 65_536;

export interface PreferencesApi {
  /** Revision 0 and no values when there is no file. */
  get(): Promise<{ readonly values: Readonly<Record<string, string>>; readonly revision: number }>;
  /** Merges. `null` removes a key. Answers the new revision. The area `preferences` tells every window. */
  put(values: Readonly<Record<string, string | null>>): Promise<{ readonly revision: number }>;
}
