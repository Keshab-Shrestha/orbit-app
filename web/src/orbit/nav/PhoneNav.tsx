import { useState } from "react";
import { Ellipsis, House, Inbox, MessagesSquare, Settings } from "lucide-react";
import { Sheet, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import type { MoreEntry } from "./MoreMenu";
import "./phone.css";

export function PhoneNav({
  entries,
  home,
  chats,
  settings,
  onChats,
  onOpen,
  onSettings,
}: {
  entries: readonly MoreEntry[];
  home: boolean;
  chats: boolean;
  settings: boolean;
  onChats: () => void;
  onOpen: (id: string) => void;
  onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const other = entries.filter(({ id }) => id !== "dashboard" && id !== "inbox").toSorted((a,b)=>Number(b.pinned)-Number(a.pinned));
  const waiting = entries.some((entry) => entry.id === "inbox" && entry.badge);
  const current = (id: string) => entries.some((entry) => entry.id === id && entry.active);
  return (
    <nav aria-label="Orbit" className="phone-dock">
      <button aria-current={home ? "page" : undefined} onClick={() => onOpen("dashboard")}>
        <House aria-hidden />
        Home
      </button>
      <button aria-current={chats ? "page" : undefined} onClick={onChats}>
        <MessagesSquare aria-hidden />
        Chats
      </button>
      {/* VoiceLoopHost owns the center control across route changes. */}
      <button
        style={{ gridColumn: 4 }}
        aria-current={current("inbox") ? "page" : undefined}
        onClick={() => onOpen("inbox")}
      >
        <Inbox aria-hidden />
        Inbox
        {waiting && (
          <span className="absolute top-2 right-1/4 size-2 rounded-full bg-primary" aria-label="Pending items" />
        )}
      </button>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-current={settings || other.some((entry) => entry.active) ? "page" : undefined}
        onClick={() => setOpen(true)}
      >
        <Ellipsis aria-hidden />
        More
        {other.some((entry) => entry.badge) && (
          <span
            className="absolute top-2 right-1/4 size-2 rounded-full bg-primary"
            aria-label="Pending items"
          />
        )}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup side="bottom" className="phone-sheet">
          <SheetTitle>Workspace</SheetTitle>
          <div className="grid grid-cols-2 gap-2">
            {other.map((entry) => (
              <button
                key={entry.id}
                aria-current={entry.active ? "page" : undefined}
                onClick={() => {
                  setOpen(false);
                  onOpen(entry.id);
                }}
              >
                <entry.icon aria-hidden />
                <span className="min-w-0 [overflow-wrap:anywhere]">{entry.label}</span>
                {entry.badge && <span className="ml-auto text-xs text-primary">{entry.badge}</span>}
              </button>
            ))}
          </div>
          <button
            aria-current={settings ? "page" : undefined}
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <Settings aria-hidden />
            Settings
          </button>
        </SheetPopup>
      </Sheet>
    </nav>
  );
}
