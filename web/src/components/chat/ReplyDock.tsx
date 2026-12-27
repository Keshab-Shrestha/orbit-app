import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useVoiceActions } from "../../orbit/voice/voiceActions";

const Dock = createContext<{
  host: HTMLDivElement | null;
  mount: (node: HTMLDivElement | null) => void;
} | null>(null);
export function ReplyProvider({ children, desktop }: { children: ReactNode; desktop: boolean }) {
  const [host, mount] = useState<HTMLDivElement | null>(null);
  return <Dock.Provider value={desktop ? { host, mount } : null}>{children}</Dock.Provider>;
}
export function MainDock({ children }: { children: ReactNode }) {
  const dock = useContext(Dock);
  const mount = dock?.mount;
  return dock ? (
    <>
      <div ref={mount} className="orbit-reply-host empty:hidden" />
      <div className="orbit-main-composer">{children}</div>
    </>
  ) : (
    children
  );
}
export function TeamReply({
  children,
  active,
  setActive,
  label,
}: {
  children: ReactNode;
  active: boolean;
  setActive: (open: boolean) => void;
  label: string;
}) {
  const dock = useContext(Dock);
  useVoiceActions([
    {
      phrases: [active ? "return to main composer" : "reply to team"],
      run: () => {
        setActive(!active);
        return active ? "Main conversation" : label;
      },
    },
  ]);
  const button = (
    <button
      type="button"
      className="rounded-lg border px-3 py-2 text-xs hover:bg-muted"
      onClick={() => setActive(!active)}
    >
      {active ? "Return to main chat" : "Reply to " + label}
    </button>
  );
  if (!active) return button;
  const reply = (
    <div className="rounded-xl border bg-card p-2">
      <div className="flex items-center justify-between px-2 text-xs">
        Team reply · {label}
        {button}
      </div>
      {children}
    </div>
  );
  return dock?.host ? createPortal(reply, dock.host) : reply;
}
