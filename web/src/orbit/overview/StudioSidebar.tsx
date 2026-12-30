import { useState } from "react";
import { macDesktop } from "../../lib/macDefaults";
import { Button } from "../../components/ui/button";
import { usePullRequestsSupported } from "../../state/environments";
import { ORBIT_PAGES } from "../orbitPages";
import { readRailPinned, writeRailPinned, normalizePinned, togglePinned } from "../nav/railPins";
import { useVoiceActions } from "../voice/voiceActions";
import { VoiceConfirmation } from "../voice/confirmation";

const previousKey = "orbit.rail.previous";
export function StudioSidebar() {
  const source = usePullRequestsSupported();
  const pages = [
    ...ORBIT_PAGES.filter(
      (page) => !["dashboard", "backup", "projects", "apps"].includes(page.id),
    ).map((page) => ({
      id: page.id as string,
      label: page.label,
    })),
    ...(source ? [{ id: "pull-requests", label: "Pull requests" }] : []),
    { id: "usage", label: "Usage" },
  ];
  const ids = pages.map((p) => p.id);
  const readPins = () => readRailPinned(ids, macDesktop ? ids : undefined);
  const [base, remember] = useState(readPins);
  const [draft, edit] = useState(base);
  const [confirmation] = useState(() => new VoiceConfirmation());
  const [status, setStatus] = useState("");
  const label = (pins: string[]) =>
    pages
      .filter((page) => pins.includes(page.id))
      .map((page) => page.label)
      .join(", ") || "No pins";
  const revision = JSON.stringify([base, draft]);
  function change(pins: string[]) {
    confirmation.cancel();
    edit(pins);
    setStatus("");
    return "Preview pins. " + label(pins);
  }
  function restore() {
    try {
      const saved = localStorage.getItem(previousKey);
      if (saved) return change(normalizePinned(JSON.parse(saved), ids));
    } catch {
      /* Keep the active layout. */
    }
    setStatus("No previous sidebar saved.");
    return "No previous sidebar saved.";
  }
  function apply() {
    confirmation.cancel();
    const latest = readPins();
    if (JSON.stringify(latest) !== JSON.stringify(base)) {
      remember(latest);
      edit(latest);
      return "Pins changed elsewhere. Review again.";
    }
    try {
      localStorage.setItem(previousKey, JSON.stringify(base));
      const next = normalizePinned(draft, ids);
      writeRailPinned(next);
      if (JSON.stringify(readPins()) !== JSON.stringify(next))
        return "Could not save sidebar.";
      remember(next);
      edit(next);
      return "Sidebar saved. " + label(next);
    } catch {
      return "Storage unavailable. No changes applied.";
    }
  }
  useVoiceActions([
    ...pages.map((page) => ({
      phrases: ["toggle sidebar " + page.label, ...(page.id === "agents" ? ["toggle sidebar Agents", "toggle sidebar Team"] : [])],
      run: () => change(togglePinned(draft, page.id, ids)),
    })),
    { phrases: ["previous sidebar"], run: restore },
    { phrases: ["read sidebar preview"], run: () => label(draft) },
    {
      phrases: ["apply sidebar"],
      run: () => {
        confirmation.request(revision);
        return "Pin " + label(draft) + " on this device. Say confirm sidebar.";
      },
    },
    {
      phrases: ["confirm sidebar"],
      run: () => (confirmation.consume(revision) ? apply() : "Review the pins again."),
    },
    { phrases: ["reset sidebar preview"], run: () => change(base) },
  ]);
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">Sidebar pins</summary>
      <p className="my-2 text-xs text-muted-foreground">
        {macDesktop ? "Choose which pages appear on the left rail." : "Saved separately · On iPhone, pins come first in More."}
      </p>
      <div className="flex flex-wrap gap-1">
        {pages.map((page) => (
          <Button
            size="orbit"
            key={page.id}
            variant={draft.includes(page.id) ? "default" : "outline"}
            aria-pressed={draft.includes(page.id)}
            onClick={() => change(togglePinned(draft, page.id, ids))}
          >
            {page.label}
          </Button>
        ))}
      </div>
      <p role="status" className="my-2 text-xs">
        {status || "Preview · " + label(draft)}
      </p>
      <div className="flex gap-2">
        <Button size="orbit" variant="ghost" onClick={restore}>
          Previous sidebar
        </Button>
        <Button size="orbit" variant="outline" onClick={() => setStatus(apply())}>
          Apply sidebar
        </Button>
      </div>
    </details>
  );
}
