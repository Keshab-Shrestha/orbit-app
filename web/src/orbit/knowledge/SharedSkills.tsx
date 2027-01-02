import { macHost } from "../../lib/macDefaults";
import { beginOperation } from "../setup/operations";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useEffect, useState, useRef } from "react";
import type { TaskRun } from "@orbit/contracts";
import { Button } from "../../components/ui/button";
import type { Skill } from "../api";
import { TextInput } from "./controls";
import { SkillUsage } from "./SkillUsage";
import { useItemSheet } from "../../sky/SheetPage";
import { SheetSkill } from "../../sky/SheetSkill";

type Status = {
  state: "current" | "updated" | "missing" | "custom" | "pending";
  skipped: number;
};
const messages = {
  current: "Hermes uses these folders. Its own skills take priority when names match.",
  updated: "Updated Hermes. Start a new Hermes session to load the list.",
  missing: "No default Hermes configuration found.",
  custom: "Hermes has custom settings. Orbit left them unchanged.",
  pending: "Hermes has a different folder list.",
};

async function checkHermes(expected: string[] | null): Promise<Status> {
  const bridge = (window as Window & {
    __TAURI_INTERNALS__?: { invoke: (name: string, args: { expected: string[] | null }) => Promise<Status> };
  }).__TAURI_INTERNALS__;
  if (!bridge) throw new Error("Use the Orbit desktop app to check Hermes.");
  const finish = beginOperation("Skills", expected ? "Update Hermes folders" : "Check Hermes folders",
    expected ? "Local configuration · cannot interrupt a file replacement" : "Local read only");
  try {
    const result = await bridge.invoke("shared_skills", { expected });
    finish("Completed", messages[result.state]);
    return result;
  } catch (cause) {
    finish("Failed", "Check the shared skills panel.");
    throw cause;
  }
}

function HermesFolders({ skills }: { skills: readonly Skill[] }) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void checkHermes(null).then(
      (s) => { if (active) setStatus(s); },
      (e) => { if (active) setError(String(e)); },
    );
    return () => { active = false; };
  }, []);
  const writing = useRef(false);
  async function update() {
    if (!review || writing.current) return "Review folders again.";
    writing.current = true;
    setBusy(true);
    let result = "Folder update failed. Check Shared skills.";
    try {
      const next = await checkHermes(skills.map((s) => s.id));
      setStatus(next);
      result = messages[next.state];
    } catch (e) {
      setError(String(e));
    }
    writing.current = false;
    setBusy(false);
    setReview(false);
    return result;
  }
  const pending = status?.state === "pending" && !error && !busy;
  const preview = "Back up the default Hermes configuration and replace its external list with all " +
    skills.length + " shared folders, including any hidden by search.";
  useVoiceActions([
    {phrases:["read hermes folder status"], run:() => busy ? "Updating Hermes." :
      error ? "Could not check Hermes folders." : status ? messages[status.state] : "Checking Hermes."},
    ...(pending ? [{
      phrases:["review hermes folders"],
      run:() => {setReview(true); return preview + " Say update Hermes folders to request confirmation.";},
    }] : []),
    ...(pending && review ? [{
      phrases:["close hermes folder review"],
      run:() => {setReview(false); return "Review closed.";},
    }] : []),
  ]);
  useConfirmedAction("skills.hermes", ["update hermes folders"], pending && review ? {
    revision: JSON.stringify(skills.map(skill => skill.id)),
    preview,
    confirm:"hermes folder update",
    execute:update,
  } : null);
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      <p role="status">{error || (status ? messages[status.state] : "Checking Hermes…")}</p>
      {!!status?.skipped && <p>Skipped {status.skipped} entries, including links and folders without a readable top-level SKILL.md.</p>}
      {status?.state === "pending" && !error && (review ? (
        <div className="space-y-2 rounded-lg border p-3 text-foreground">
          <p>Use all {skills.length} folders below in the default Hermes profile? Orbit backs up ~/.hermes/config.yaml and replaces its managed list of external folders. Your skill files stay in place.</p>
          <ul className="max-h-32 overflow-auto font-mono">{skills.map((skill) => <li key={skill.id}>{skill.id.slice(5)}</li>)}</ul>
          <div className="flex gap-2">
            <Button size="orbit" disabled={busy} onClick={() => void update()}>Update Hermes</Button>
            <Button size="orbit" variant="outline" disabled={busy} onClick={() => setReview(false)}>Cancel</Button>
          </div>
        </div>
      ) : <Button size="orbit" variant="outline" onClick={() => setReview(true)}>Review Hermes folders</Button>)}
    </div>
  );
}

export function SharedSkills({ skills, match, refresh, usage, unavailable }: {
  skills: readonly Skill[];
  match?: string | undefined;
  refresh: () => void;
  usage: ReadonlyMap<string, readonly TaskRun[]>;
  unavailable: boolean;
}) {
  const oneInSheet = useItemSheet();
  const [term, setTerm] = useState("");
  const [selected, select] = useState(match);
  const shared = skills.filter((s) => s.id.startsWith("user:"));
  const visible = shared.filter((s) => (!match || s.id === match) &&
    [s.name, s.description, s.id.slice(5)].some((part) => part.toLowerCase().includes(term.trim().toLowerCase())));
  const picked = visible.find((s) => s.id === selected) ?? visible[0];
  useVoiceActions([
    { phrases:["refresh shared skills"], run:() => { refresh(); return "Refreshing shared skills."; } },
    { phrases:["search shared skills"], prefix:"search shared skills", run:value => {
      setTerm(value); select(undefined);
      return value ? "Searching shared skills for " + value : "Shared skill search cleared.";
    } },
    { phrases:["clear shared skill search"], run:() => { setTerm(""); return "Shared skill search cleared."; } },
    { phrases:["read shared skills"], run:() => [
      visible.length + " shared skills", ...visible.slice(0,8).map(s => s.name),
      ...(visible.length > 8 ? ["Use search shared skills to narrow the list."] : []),
    ].join(". ") },
    { phrases:["select shared skill"], prefix:"select shared skill", run:value => {
      const matches = visible.filter(s => [s.name,s.id.slice(5)].some(part => part.toLowerCase() === value.toLowerCase()));
      if (matches.length !== 1) return "Use the exact shared folder name.";
      select(matches[0]!.id);
      return matches[0]!.name + ". Read only.";
    } },
    { phrases:["read selected shared skill"], run:() => picked ?
      [picked.name, picked.description, picked.agentIds.length + " assigned", picked.automaticAgentIds?.length && picked.automaticAgentIds.length + " matched from SOUL.md"].filter(Boolean).join(". ") :
      "No shared skill selected." },
  ]);
  const collision = picked && skills.some((s) => s.id !== picked.id && s.name.toLowerCase() === picked.name.toLowerCase());
  if (oneInSheet && picked)
    return <SheetSkill skill={picked} sameName={!!collision} usage={<SkillUsage runs={usage.get(picked.id) ?? []} unavailable={unavailable} />} />;
  return (
    <>
      <section className="space-y-2 rounded-(--surface-radius) border bg-card p-(--box-padding)">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-mono text-sm">~/.claude/skills</h2>
          <Button size="orbit" variant="outline" onClick={refresh}>Refresh library</Button>
        </div>
        <details className="text-sm"><summary className="cursor-pointer">How shared skills are assigned</summary><p className="text-sm">Orbit uses each agent’s <code>soul.md</code> to assign all matching shared skills and skip duplicates. Tasks load manual skills first, then the strongest matches that fit. Shared files stay read-only.</p></details>
        {macHost && <HermesFolders key={JSON.stringify(shared.map((s) => s.id))} skills={shared} />}
      </section>
      <div className="grid gap-(--section-gap) rounded-(--surface-radius) border border-(--surface-border) bg-card p-(--box-padding) md:grid-cols-[minmax(12rem,30%)_minmax(0,1fr)]">
        <div className={`min-w-0 space-y-2 md:block ${selected && picked ? "hidden" : ""}`}>
          <TextInput type="search" aria-label="Search shared skills" placeholder="Search shared skills" value={term} onChange={(e) => setTerm(e.target.value)} />
          <ul aria-label="Shared skills" className="max-h-[50vh] space-y-1 overflow-auto">
            {visible.map((skill) => (
              <li key={skill.id}>
                <button type="button" className="w-full rounded-lg border border-transparent px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:border-border aria-pressed:bg-muted"
                  aria-pressed={skill.id === picked?.id} onClick={() => select(skill.id)}>
                  <span className="block truncate font-medium">{skill.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{skill.id.slice(5)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        {picked ? (
          <article className={`min-w-0 space-y-3 md:block ${selected ? "" : "hidden"}`}>
            <button type="button" className="text-sm underline md:hidden" onClick={() => select(undefined)}>← Shared skills</button>
            <h3 className="break-words font-medium">{picked.name}</h3>
            <p className="break-all font-mono text-xs text-muted-foreground">~/.claude/skills/{picked.id.slice(5)}/SKILL.md</p>
            <p className="text-xs text-muted-foreground">Read only · {picked.agentIds.length} assigned {picked.agentIds.length === 1 ? "agent" : "agents"}</p>
            {!!picked.automaticAgentIds?.length &&
              <p className="text-xs text-muted-foreground">Matched from SOUL.md for {picked.automaticAgentIds.length} {picked.automaticAgentIds.length === 1 ? "agent" : "agents"}</p>}
            {collision && <p className="text-sm">Another skill has this name. Choose the shared folder in agent settings to use this version.</p>}
            <SkillUsage runs={usage.get(picked.id) ?? []} unavailable={unavailable} />
            <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-4 text-xs [overflow-wrap:anywhere]">{picked.body}</pre>
          </article>
        ) : <p className="text-sm">{shared.length ? "No matching shared skill." : "Add a folder containing SKILL.md to ~/.claude/skills, then refresh the library."}</p>}
      </div>
    </>
  );
}
