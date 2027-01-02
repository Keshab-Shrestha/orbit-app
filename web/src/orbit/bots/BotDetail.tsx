import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { useListMotion } from "../../motion/listMotion";
import { nameHue } from "../../sky/hues";
import { BotFace, Face } from "./BotFace";
import { leave } from "./botMotion";
import { usersOf, waitingFor } from "./botApprovals";
import type { LearnedSkill, LessonScore, Manager } from "./managerClient";
import { botKey, EditBot, type Managers } from "./ManagerPanels";
import { openTeam } from "./openTeam";
import { botLine, type Bot } from "./useBots";
import "./bots.css";
import "./crew.css";

const NO_SCORE = { code: "", used: 0, good: 0, bad: 0, again: 0, resting: false };
/** The lessons with their scores. A resting lesson stands last. */
const lessonRows = (manager: Manager) =>
  manager.lessons.map((line) => ({ line, score: manager.lessonScores.find((row) => row.line === line) ?? { line, ...NO_SCORE } }))
    .sort((a, b) => Number(a.score.resting) - Number(b.score.resting));

const scoreText = ({ used, good, bad, again, resting }: LessonScore): string => {
  if (used === 0) return "Not used in a job yet";
  const open = used - good - bad;
  const counts = [`Used in ${used} ${used === 1 ? "job" : "jobs"}: ${good} went well, ${bad} did not`, open > 0 && `${open} not rated`].filter(Boolean).join(", ");
  return [counts, again > 0 && `The same trouble came back ${again === 1 ? "once" : `${again} times`}`, resting && "The bot stopped using it"].filter(Boolean).join(". ");
};

/** Everything about one bot, in the side panel of the Crew page. What waits for the owner is in the Inbox. */
export function BotDetail({ manager, bots, managers, talk }: { readonly manager: Manager; readonly bots: ReadonlyArray<Bot>; readonly managers: Managers; readonly talk: (project: string) => void }) {
  const { team } = managers;
  const [isEditing, setEditing] = useState(false);
  const root = useRef<HTMLElement>(null);
  useListMotion(root);
  const places = team.assignments.filter((row) => row.manager === manager.id).flatMap((row) => {
    const bot = bots.find((other) => other.project === row.project);
    return bot ? [{ bot, isLead: row.lead }] : [];
  });
  const leads = places.filter((place) => place.isLead);
  const learned = team.learnedSkills.filter((skill) => skill.state === "kept" && (skill.for === null || skill.for.includes(manager.id)));
  const waiting = waitingFor(team, manager.id);
  const { good, fix, total } = manager.jobs;
  const removeLesson = async (button: HTMLElement, line: string) => {
    const comeBack = await leave(button.closest("li"));
    if (!(await managers.send({ action: "decide", kind: "lesson", manager: manager.id, preference: line, approve: false }))) comeBack();
  };
  const removeSkill = async (button: HTMLElement, skill: LearnedSkill) => {
    if (!window.confirm(`Remove the skill ${skill.name}? It leaves: ${usersOf(team, skill)}.`)) return;
    const comeBack = await leave(button.closest("li"));
    if (!(await managers.send({ action: "decide", kind: "skill", preference: skill.id, approve: false }))) comeBack();
  };
  return (
    <section ref={root} className="bot-detail" aria-label={`Details of ${manager.name}`}>
      <header>
        {leads[0] ? <BotFace bot={leads[0].bot} size={56} mood="awake" /> : <Face kind="bot" hue={nameHue(manager.name)} size={56} mood="awake" />}
        <div>
          <p>{leads.length > 0 ? "Lead" : places.length > 0 ? "Helper" : "Not on a project"}</p>
          <p>{total === 0 ? "No jobs yet" : `Recent jobs: ${good} good, ${fix} needed a fix, ${total - good - fix} not rated`}</p>
        </div>
      </header>
      {managers.error && <p role="alert" className="text-sm text-[var(--orbit-danger)]">{managers.error}</p>}
      {waiting > 0 && <Link to="/orbit/work" search={{ tab: "inbox" }} className="team-strip"><span>{waiting === 1 ? "1 suggestion waits" : `${waiting} suggestions wait`} for you</span><b>Open Inbox</b></Link>}
      {(manager.personality || manager.rules) && <div className="grid gap-2 text-sm">{[manager.personality, manager.rules].filter(Boolean).map((text) => <p key={text} className="whitespace-pre-wrap">{text}</p>)}</div>}
      {places.length > 0 && <>
        <h3>Projects</h3>
        <ul className="manager-asks">{places.map(({ bot, isLead }) => (
          <li key={bot.project}>
            <p><b>{bot.projectName}</b> · {isLead ? "Lead" : "Helper"}<br /><small className="text-muted-foreground">{botLine(bot) ?? "No open work"}</small></p>
            <div>
              {isLead && <Button size="orbit" onClick={() => talk(bot.project)}>Talk</Button>}
              <Button size="orbit" variant="outline" aria-label={`Change the team of ${bot.projectName}`} onClick={() => openTeam(bot.project)}>Change team</Button>
            </div>
          </li>
        ))}</ul>
      </>}
      {isEditing ? <EditBot key={botKey(manager)} manager={manager} editRules={leads.length === 0} managers={managers} done={() => setEditing(false)} />
        : <div><Button size="orbit" variant="outline" onClick={() => setEditing(true)}>Edit bot</Button></div>}
      {!isEditing && manager.skills.length + manager.preferences.length > 0 && <>
        <h3>What it knows</h3>
        <ul className="list-disc ps-5 text-sm">{[...manager.skills, ...manager.preferences].map((line) => <li key={line}>{line}</li>)}</ul>
      </>}
      <h3>Lessons</h3>
      {manager.lessons.length === 0 ? <p className="text-sm text-muted-foreground">No lessons yet. The bot writes them after its jobs.</p> : (
        <ul className="manager-asks">{lessonRows(manager).map(({ line, score }) => (
          <li key={line}>
            <p>{line}<br /><small className="text-muted-foreground">{manager.taught.includes(score.code) ? "From the lead. " : ""}{scoreText(score)}</small></p>
            <div>
              {score.resting && <Button size="orbit" variant="outline" aria-label={`Use the lesson again: ${line}`} onClick={() => void managers.send({ action: "decide", kind: "lesson", manager: manager.id, preference: line, approve: true })}>Use again</Button>}
              <Button size="orbit" variant="outline" aria-label={`Remove the lesson ${line}`} onClick={(event) => void removeLesson(event.currentTarget, line)}>Remove</Button>
            </div>
          </li>
        ))}</ul>
      )}
      <h3>Learned skills</h3>
      {learned.length === 0 ? <p className="text-sm text-muted-foreground">No learned skills yet.</p> : (
        <ul className="manager-asks">{learned.map((skill) => (
          <li key={skill.id}>
            <p><b>{skill.name}</b> · {usersOf(team, skill)}<br />When: {skill.when}<br />Steps: {skill.steps}</p>
            <div><Button size="orbit" variant="outline" aria-label={`Remove the skill ${skill.name}`} onClick={(event) => void removeSkill(event.currentTarget, skill)}>Remove</Button></div>
          </li>
        ))}</ul>
      )}
    </section>
  );
}
