import { useRef, useState } from "react";
import { useOrbitApi, type Plugin } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { Button } from "../../components/ui/button";

export function PluginVersion({ plugin, busy }: { plugin: Plugin; busy: boolean }) {
  const { plugins } = useOrbitApi();
  const [version, setVersion] = useState("");
  const [message, report] = useState("");
  const lock = useRef(false);
  const target =
    version === "restore"
      ? plugin.previousSource
      : /^\d+\.\d+\.\d+$/.test(version)
        ? plugin.source.replace(/(@[\d.]+|@latest)?( --isolated)?$/, "@" + version + "$2")
        : undefined;
  const summary =
    plugin.source +
    (plugin.previousSource
      ? ". Previous pin " + plugin.previousSource
      : ". No previous exact pin.");
  const warning =
    "Disable and untrust this server first. Changing versions clears agent access and test results. The next trusted launch can download and run package code.";
  const ready = target && target !== plugin.source && !plugin.enabled && !plugin.trusted && !busy;
  const preview = "Change " + plugin.name + " to " + target + " and clear all grants?";
  async function save() {
    if (!ready || lock.current || !plugins.pinVersion) return "Version change unavailable.";
    lock.current = true;
    return (async () => {
      try {
        await plugins.pinVersion!(plugin.id, plugin.source, version);
        return "Version saved. Review trust, test the connection and assign agents again.";
      } catch {
        return "Cannot apply this version. Check the current server and exact release number.";
      }
    })().finally(() => {
      lock.current = false;
    });
  }
  useVoiceActions([
    { phrases: ["read plugin version"], run: () => summary + " " + warning },
    {
      phrases: ["review plugin update"],
      prefix: "review plugin update",
      run: (v) => {
        const digits = [
          "zero",
          "one",
          "two",
          "three",
          "four",
          "five",
          "six",
          "seven",
          "eight",
          "nine",
        ];
        const next = v
          .trim()
          .toLowerCase()
          .replace(/\b[a-z]+\b/g, (word) =>
            digits.includes(word) ? String(digits.indexOf(word)) : word,
          )
          .replace(/\s+(?:point|dot)\s+/g, ".");
        if (!/^\d+\.\d+\.\d+$/.test(next))
          return "Say review plugin update followed by three version numbers separated by dots.";
        setVersion(next);
        return next + ". " + warning;
      },
    },
    {
      phrases: ["restore previous version"],
      run: () => {
        if (!plugin.previousSource) return "No previous pin.";
        setVersion("restore");
        return "Review " + plugin.previousSource + ". Say apply plugin version.";
      },
    },
    {
      phrases: ["cancel plugin update"],
      run: () => {
        setVersion("");
        return "Review cleared.";
      },
    },
  ]);
  useConfirmedAction(
    "plugin.version",
    ["apply plugin version"],
    ready
      ? {
          revision: JSON.stringify([plugin, target]),
          preview,
          confirm: "plugin version",
          execute: save,
        }
      : null,
  );
  return (
    <section className="space-y-2 rounded-(--surface-radius) border bg-card p-3 text-sm" aria-label="Plugin version">
      <strong>Package version</strong>
      <p className="text-muted-foreground">{warning}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Exact release version"
          className="w-28 rounded border bg-transparent px-2 py-1"
          placeholder="x.y.z"
          value={version === "restore" ? "" : version}
          onChange={(e) => setVersion(e.target.value.trim())}
        />
        {plugin.previousSource && (
          <Button size="xs" variant="outline" onClick={() => setVersion("restore")}>
            Review previous
          </Button>
        )}
        <Button
          disabled={!ready}
          size="xs"
          onClick={() => {
            if (window.confirm(preview)) void save().then(report);
          }}
        >
          Apply version
        </Button>
        {version && <button onClick={() => setVersion("")}>Cancel</button>}
      </div>
      <p role="status" className="break-all">
        {message || (target ? "Next launch · " + target : summary)}
      </p>
    </section>
  );
}
