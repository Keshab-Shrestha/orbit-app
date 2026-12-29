import type { ReactNode } from "react";
import { useOrbitQuery, type OrbitApi, type Skill } from "../orbit/api";
import { Markdown } from "../orbit/knowledge/Markdown";
import { Craft } from "./Craft";
import { craftKind } from "./craftKind";
import { nameHue } from "./hues";

const readAgents = (api: OrbitApi) => api.agents.list();

/** One shared skill in plain words. The instruction file stays closed until the reader opens it. */
export function SheetSkill({ skill, sameName, usage }: { readonly skill: Skill; readonly sameName: boolean; readonly usage: ReactNode }) {
  const agents = useOrbitQuery(["agents"], readAgents).data ?? [];
  const automatic = new Set(skill.automaticAgentIds ?? []);
  const used = agents.filter((agent) => automatic.has(agent.id) || skill.agentIds.includes(agent.id));
  return (
    <article className="sheet-skill" style={{ "--hue": nameHue(skill.name) } as React.CSSProperties}>
      <div className="sheet-hero"><Craft kind={craftKind(skill.name + " " + skill.description)} size={108} state={used.length ? "working" : "idle"} /></div>
      <p className="sheet-lead">{skill.description || "This skill has no description."}</p>
      <dl>
        <div><dt>Used by</dt><dd>{used.length ? used.map((agent) => agent.name + (automatic.has(agent.id) ? " (automatic)" : "")).join(", ") : "No agent yet"}</dd></div>
        <div><dt>Kept in</dt><dd><code>~/.claude/skills/{skill.id.slice(5)}</code></dd></div>
        <div><dt>Changes</dt><dd>Read only in Orbit</dd></div>
      </dl>
      {sameName && <p className="sheet-warn">Another skill has this name. Choose the shared folder in agent settings to use this version.</p>}
      {usage}
      <details className="sheet-file">
        <summary>Read the full instructions</summary>
        <Markdown source={skill.body} />
      </details>
    </article>
  );
}
