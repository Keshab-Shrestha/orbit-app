import { levels, useProjectNarration } from "./narration";
import { useVoiceActions } from "./voiceActions";

export function ProjectNarration({ project }: { project: string }) {
  const { local, global, level, set } = useProjectNarration(project);
  const description = level + (global === "Silent" ? " · global mute" : local ? " · project" : " · global");
  useVoiceActions([
    { phrases: ["read project narration"], run: () => description },
    { phrases: ["reset project narration"], run: () => set(null) },
    ...levels.map(option => ({
      phrases: ["set project narration to " + option], run: () => set(option),
    })),
  ]);
  return <label className="flex flex-wrap items-center justify-between gap-1 text-xs">
    <span>Updates · {description}</span>
    <select className="rounded border bg-background p-1" aria-label="Project narration" value={local ?? ""}
      onChange={event => set(levels.find(item => item === event.target.value) ?? null)}>
      <option value="">Use global</option>
      {levels.map(item => <option key={item}>{item}</option>)}
    </select>
  </label>;
}
