import { useEffect, useState } from "react";
import {
  SettingsRow,
  SettingsSection,
  SettingsSearchTarget,
} from "../../components/settings/settingsLayout";
import { searchableSetting } from "../../components/settings/settingsSearch";
import { Switch } from "../../components/ui/switch";
import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { useVoiceActions } from "./voiceActions";
import type { CompanionCharacter } from "./companionVoice";

// Reuse stored IDs so upgrading requires no settings rewrite.
const characters = [
  { id: "lantern", name: "Nova", file: "nova", aliases: ["lantern", "moon", "cat", "dog"] },
  { id: "dawn", name: "Relay", file: "relay", aliases: ["dawn", "ember", "caterpillar"] },
  { id: "tide", name: "Prism", file: "prism", aliases: ["tide", "moss", "butterfly"] },
] satisfies Array<{
  id: CompanionCharacter;
  name: string;
  file: string;
  aliases: CompanionCharacter[];
}>;

async function visibility(enabled?: boolean) {
  const desktop = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke: (name: string, args: { enabled: boolean | null }) => Promise<boolean>;
    };
  };
  if (!desktop.__TAURI_INTERNALS__) throw Error("Open the Orbit Mac app.");
  const result = await desktop.__TAURI_INTERNALS__.invoke("companion_visibility", {
    enabled: enabled ?? null,
  });
  if (typeof result !== "boolean") throw Error("Unable to check the desktop companion.");
  return result;
}

async function change(enabled: boolean) {
  try {
    const on = await visibility(enabled);
    window.dispatchEvent(new Event("orbit-companion-changed"));
    return on ? "Desktop companion on." : "Desktop companion off.";
  } catch {
    return "Could not change the desktop companion. Check the Mac app bundle.";
  }
}
async function choose(character: (typeof characters)[number]) {
  try {
    await updateClientSettings({ desktopCompanionCharacter: character.id });
    return character.name + " selected.";
  } catch {
    return "Could not save the companion character.";
  }
}
export function CompanionCommands() {
  useVoiceActions([
    {
      phrases: ["show desktop companion", "turn on companion", "enable companion"],
      run: () => change(true),
    },
    {
      phrases: ["hide desktop companion", "turn off companion", "disable companion"],
      run: () => change(false),
    },
    ...characters.map((c) => ({
      phrases: [`choose ${c.name} as companion`, `use ${c.name} as companion`],
      run: () => choose(c),
    })),
  ]);
  return null;
}

function observeVisibility(setOn: (value: boolean | null) => void) {
  let active = true;
  let revision = 0;
  const refresh = () => {
    if (document.hidden) return;
    const request = ++revision;
    void visibility().then(
      (value) => {
        if (active && request === revision) setOn(value);
      },
      () => {
        if (active && request === revision) setOn(null);
      },
    );
  };
  refresh();
  // View and the menu bar can independently start or stop the native helper.
  const timer = window.setInterval(refresh, 2000);
  window.addEventListener("focus", refresh);
  window.addEventListener("orbit-panel-show", refresh);
  window.addEventListener("orbit-companion-changed", refresh);
  return () => {
    active = false;
    window.clearInterval(timer);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("orbit-panel-show", refresh);
    window.removeEventListener("orbit-companion-changed", refresh);
  };
}

function useCompanionControl() {
  const settings = useClientSettings();
  const [on, setOn] = useState<boolean | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => observeVisibility(setOn), []);
  const selected =
    characters.find((c) =>
      (c.aliases as readonly CompanionCharacter[]).includes(settings.desktopCompanionCharacter),
    ) ?? characters[0]!;
  return {
    on,
    selected,
    message,
    setMessage,
    control: (
      <Switch
        aria-label="Show desktop companion"
        checked={on === true}
        disabled={busy || on == null}
        onCheckedChange={async (value) => {
          setBusy(true);
          const result = await change(value);
          setMessage(result.startsWith("Could") ? result : "");
          setBusy(false);
        }}
      />
    ),
  };
}

export function CompanionStrip({ href }: { href: string }) {
  const { selected, message, control } = useCompanionControl();
  return (
    <footer className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5 text-xs">
      <a href={href} className="flex flex-1 items-center gap-2 hover:underline">
        <img alt="" className="size-8" src={"/companions/" + selected.file + ".svg"} />
        {message || selected.name + " · Desktop companion"}
      </a>
      {control}
    </footer>
  );
}

export function DesktopCompanionSettings() {
  const { on, selected, message, setMessage, control } = useCompanionControl();
  return (
    <SettingsSection title="Desktop companion">
      <SettingsRow
        {...searchableSetting("desktop-companion-enabled")}
        description={
          on === null
            ? "Companion unavailable. Open the updated Orbit Mac app."
            : on === undefined
              ? "Checking the Mac companion…"
              : "Drag it anywhere on your desktop. It shows thinking, work, approval requests and completed tasks, even with Talk off."
        }
        control={control}
      />
      <SettingsSearchTarget
        {...searchableSetting("desktop-companion-character")}
        className="grid grid-cols-3 gap-2 p-3"
        role="group"
        aria-label="Companion character"
      >
        {characters.map((c) => (
          <button
            type="button"
            key={c.id}
            aria-pressed={selected.id === c.id}
            className="grid min-w-0 cursor-pointer justify-items-center rounded-xl border border-border bg-background/50 px-1 py-2 text-xs font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/10"
            onClick={async () => setMessage(await choose(c))}
          >
            <img
              aria-hidden="true"
              alt=""
              className="aspect-square w-full max-w-20"
              src={"/companions/" + c.file + ".svg"}
            />
            {c.name}
          </button>
        ))}
      </SettingsSearchTarget>
      {message && (
        <p className="px-3 pb-2 text-xs" role="status">
          {message}
        </p>
      )}
    </SettingsSection>
  );
}
