import {
  Bot,
  CalendarDays,
  Check,
  Clock3,
  FileText,
  GitBranch,
  Play,
  Sparkles,
  Wrench,
} from "lucide-react";

const motifs = {
  team: [Wrench, Bot, Sparkles],
  workflow: [Play, GitBranch, Check],
  schedule: [Clock3, CalendarDays, FileText],
};

export type Motif = keyof typeof motifs;

export function EmptyArtwork({ motif }: { motif: Motif }) {
  return (
    <div className="orbit-motif" aria-hidden>
      {motifs[motif].map((Icon, i) => (
        <span key={i}>
          <Icon size={i === 1 ? 25 : 17} strokeWidth={1.6} />
        </span>
      ))}
    </div>
  );
}
