import { useState } from "react";

import { TextInput } from "./controls";
import { Button } from "../../components/ui/button";

/** An address bar and a safe frame. The web page itself needs the desktop shell, so nothing loads here. */
export function WorkspaceBrowser() {
  const [address, setAddress] = useState("http://localhost:3000");
  const [went, setWent] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setWent(address.trim() || null);
        }}
      >
        <TextInput
          aria-label="Address"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          className="font-[family-name:var(--orbit-font-mono)]"
        />
        <Button size="orbit" variant="outline" type="submit">Go</Button>
      </form>
      <div
        role="region"
        aria-label="Web panel"
        className="flex min-h-48 flex-col items-center justify-center gap-1.5 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-inset-bg)] p-5 text-center"
      >
        <p className="text-[length:var(--orbit-text-reading)] font-semibold">The web panel needs the desktop shell</p>
        <p className="max-w-md text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
          A browser tab cannot show other sites inside this page. Open Orbit in the desktop app to use this panel.
        </p>
        {went ? (
          <p className="max-w-full break-all font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
            Would open {went}
          </p>
        ) : null}
      </div>
    </div>
  );
}
