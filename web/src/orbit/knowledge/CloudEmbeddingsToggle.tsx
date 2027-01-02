import { macDesktop, computerName } from "../../lib/macDefaults";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { Switch } from "../../components/ui/switch";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

// ADR-118. One switch: use a cloud provider for neural embeddings. Off by default. The local search (word match and a 256-dimension vector made on
// this Mac) always runs. When the switch is on, the memory search sends its query text, and Embed sends notes and facts, to OpenRouter or OpenAI.

export function CloudEmbeddingsToggle() {
  const on = useClientSettings((settings) => settings.cloudEmbeddings);
  const labelId = useId();
  const hintId = useId();
  if(macDesktop)return <p className="rounded-lg border p-3 text-xs">Cloud embeddings off · Local matching on this {computerName} only</p>;
  return (
    <div className="flex items-start justify-between gap-4 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] p-3" data-testid="cloud-embeddings-toggle">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg)]">
          Use cloud embeddings
        </span>
        <span id={hintId} className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
          Off: search stays on this {computerName}. On: a search sends your query, and Embed sends your notes and facts, to OpenRouter or OpenAI with your key. Saved on this device.{" "}
          <Link to="/settings/providers" className="underline underline-offset-4">
            Add a key
          </Link>
        </span>
      </div>
      <Switch aria-labelledby={labelId} aria-describedby={hintId} checked={on} onCheckedChange={(next) => updateClientSettings({ cloudEmbeddings: next })} />
    </div>
  );
}
