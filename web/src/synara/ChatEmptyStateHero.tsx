// FILE: ChatEmptyStateHero.tsx
// Purpose: Render the centered empty-state hero for blank transcripts.
// Layer: Chat presentation
// Depends on: the caller-supplied project display name.

import type { ReactNode } from "react";
import { OrbitPortrait } from "../motion/OrbitPortrait";

export function ChatEmptyStateHero({ project }: { project: ReactNode }) {
  return (
    <div data-empty-chat-backdrop-quiet className="flex w-full flex-col items-center gap-5 select-none">
      <OrbitPortrait compact />
      <div className="flex w-full min-w-0 flex-col items-center gap-1">
        <h1 className="text-2xl leading-[1.25] font-semibold tracking-[-0.025em] text-foreground">Let's build</h1>
        {project && <div className="max-w-full truncate text-ui-lg text-muted-foreground">{project}</div>}
      </div>
    </div>
  );
}
