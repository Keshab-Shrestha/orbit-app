import { Companion } from "./Companion";

/** Decorative trajectories. Live assignments are rendered by the graph itself. */
export function OrbitPortrait({ compact = false }: { compact?: boolean }) {
  return (
    <div className="orbit-portrait" data-compact={compact} aria-hidden>
      <div className="portrait-paths">
        <i />
        <i />
        <i />
      </div>
      <Companion size={compact ? 76 : 92} />
    </div>
  );
}
