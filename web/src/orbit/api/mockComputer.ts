// The mock of the Computer area. Plain fixtures: control is off, the backend is a dry run, the audit is empty.
// The mock checks the same bounds as the Rust store, so the settings form shows the same refusals.
import type { MockBus } from "./mockBus";
import type { ComputerApi, ComputerSettings, ComputerStatus } from "./computerTypes";
import { OrbitApiError } from "./liveHttp";

const settingsFixture: ComputerSettings = { enabled: false, maxSteps: 0, maxMinutes: 0, haltChord: "ctrl+opt+esc", typedTextPreviewChars: 120, liveInput: false, takeoverStop: true };

const invalid = (field: string, rule: string) => new OrbitApiError(400, "invalid_input", `${field}: ${rule}`);
const inRange = (value: number | undefined, min: number, max: number) => value === undefined || (Number.isInteger(value) && value >= min && value <= max);

export function createComputerMock(bus: MockBus): ComputerApi {
  let settings = settingsFixture;
  const status = (): ComputerStatus => ({
    enabled: settings.enabled,
    live: false,
    backend: "dry_run",
    liveInput: settings.liveInput,
    liveMissing: [settings.liveInput ? "driver_missing" : "setting_off"],
    permissions: { accessibility: "not_checked", screenRecording: "not_checked" },
  });
  return {
    status: async () => status(),
    requestPermissions: async () => { throw new OrbitApiError(503, "HELPER_OFFLINE", "The screen helper is unavailable in the demo."); },
    settings: async () => settings,
    async updateSettings(patch) {
      if (!inRange(patch.maxSteps, 0, 1_000_000)) throw invalid("maxSteps", "must be from 0 to 1000000 (0 is no limit)");
      if (!inRange(patch.maxMinutes, 0, 100_000)) throw invalid("maxMinutes", "must be from 0 to 100000 (0 is no limit)");
      if (!inRange(patch.typedTextPreviewChars, 20, 500)) throw invalid("typedTextPreviewChars", "must be from 20 to 500");
      if (patch.haltChord !== undefined && !/^(?:(?:ctrl|opt|alt|shift|cmd)\+)+[a-z0-9]+$/iu.test(patch.haltChord.trim())) {
        throw invalid("haltChord", "needs at least one modifier and one key, like ctrl+opt+esc");
      }
      settings = { ...settings, ...patch, ...(patch.haltChord === undefined ? {} : { haltChord: patch.haltChord.trim().toLowerCase() }) };
      bus.emit({ area: "computer", type: "updated" });
      return settings;
    },
    audit: async () => [],
  };
}
