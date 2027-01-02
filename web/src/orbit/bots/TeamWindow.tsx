import { DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "../../components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { nameHue } from "../../sky/hues";
import { Face } from "./BotFace";
import type { Manager, ManagerFields } from "./managerClient";
import { botKey, EditBot, useManagerTeam } from "./ManagerPanels";
import { openTeam, useOpenTeam } from "./openTeam";
import { useBots, type Bot } from "./useBots";
import "./bots.css";

type Place = "lead" | "helper" | "free";

const Look = ({ manager, detail, size }: { readonly manager: Manager; readonly detail: string; readonly size: number }) => <>
  <Face kind="bot" hue={nameHue(manager.name)} size={size} mood="awake" />
  <b title={manager.name}>{manager.name}</b>
  <small title={detail}>{detail}</small>
</>;

function BotCard({ manager, detail, place, size = 40, isLocked, children }: {
  readonly manager: Manager; readonly detail: string; readonly place: Place; readonly size?: number; readonly isLocked: boolean; readonly children: ReactNode;
}) {
  const isFixed = place === "lead";
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: manager.id, data: { place }, disabled: isFixed || isLocked });
  // Each move also has a button, so the card itself is no stop for the keyboard.
  return (
    <div ref={setNodeRef} {...listeners} className="team-bot" data-fixed={isFixed || undefined} data-lifted={isDragging || undefined}>
      <Look manager={manager} detail={detail} size={size} />
      <div>{children}</div>
    </div>
  );
}

function Zone({ place, from, className = "", children }: { readonly place: Place; readonly from: Place | null; readonly className?: string; readonly children: ReactNode }) {
  const isOpen = from !== null && from !== place;
  const { setNodeRef, isOver } = useDroppable({ id: place, disabled: !isOpen });
  return <div ref={setNodeRef} className={`team-zone ${className}`} data-open={isOpen || undefined} data-over={(isOpen && isOver) || undefined}>{children}</div>;
}

/** The form opens below the bots, which can be out of view. */
const showForm = (form: HTMLElement | null) => form?.scrollIntoView({ block: "start" });

function TeamBoard({ bot, bots }: { readonly bot: Bot; readonly bots: ReadonlyArray<Bot> }) {
  const managers = useManagerTeam(bots.length);
  const { team } = managers;
  const [held, setHeld] = useState<{ readonly id: string; readonly from: Place } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState<{ readonly text: string; readonly undo?: ManagerFields } | null>(null);
  // A short press on a phone scrolls. A longer one picks the bot up.
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }));

  const project = bot.project;
  const rows = team.assignments.filter((row) => row.project === project);
  const byId = new Map(team.managers.map((manager) => [manager.id, manager]));
  const lead = byId.get(rows.find((row) => row.lead)?.manager ?? "");
  const helpers = rows.filter((row) => !row.lead).flatMap((row) => byId.get(row.manager) ?? []);
  const free = team.managers.filter((manager) => !rows.some((row) => row.manager === manager.id));
  const elsewhere = (manager: Manager) => {
    const names = team.assignments.filter((row) => row.manager === manager.id && row.project !== project)
      .flatMap((row) => bots.find((other) => other.project === row.project)?.projectName ?? []);
    return names.length > 0 ? `${names.length === 1 ? "On" : `On ${names.length}:`} ${names.join(", ")}` : "No project yet";
  };
  const leadsAny = (manager: Manager) => team.assignments.some((row) => row.manager === manager.id && row.lead);

  const run = async (fields: ManagerFields, done: { readonly text: string; readonly undo: ManagerFields } | null) => {
    setBusy(true);
    setMoved(null);
    const isSaved = await managers.send(fields);
    setBusy(false);
    if (isSaved) setMoved(done);
    return isSaved;
  };
  const move = (manager: Manager, from: Place, to: Place) => {
    if (busy || from === to || from === "lead") return;
    if (to === "lead" && lead) {
      void (from === "helper"
        ? run({ action: "lead", project, manager: manager.id }, { text: `${manager.name} leads now. ${lead.name} is a helper.`, undo: { action: "lead", project, manager: lead.id } })
        : run({ action: "assign", project, manager: manager.id }, { text: `${manager.name} leads now. ${lead.name} is back in Your bots.`, undo: { action: "assign", project, manager: lead.id } }));
    } else if (to === "helper") {
      void run({ action: "add", project, manager: manager.id }, { text: `${manager.name} helps on this project.`, undo: { action: "remove", project, manager: manager.id } });
    } else if (to === "free") {
      void run({ action: "remove", project, manager: manager.id }, { text: `${manager.name} left this project.`, undo: { action: "add", project, manager: manager.id } });
    }
  };
  const edit = (manager: Manager) => <button type="button" aria-label={`Edit ${manager.name}`} aria-expanded={editing === manager.id} onClick={() => setEditing(editing === manager.id ? null : manager.id)}>Edit</button>;
  const edited = editing ? byId.get(editing) : undefined;
  const heldBot = held ? byId.get(held.id) : undefined;
  const from = held?.from ?? null;

  if (!lead) return <p role={managers.error ? "alert" : undefined} className="text-sm text-muted-foreground">{managers.error ?? "Loading the team…"}</p>;
  return (
    <DndContext sensors={sensors} collisionDetection={pointerWithin}
      onDragStart={({ active }) => setHeld({ id: String(active.id), from: active.data.current?.place as Place })}
      onDragCancel={() => setHeld(null)}
      onDragEnd={({ active, over }) => {
        const manager = byId.get(String(active.id));
        setHeld(null);
        if (manager && over) move(manager, active.data.current?.place as Place, over.id as Place);
      }}>
      <div className="team" aria-busy={busy}>
        <Zone place="lead" from={from} className="team-lead">
          <BotCard manager={lead} place="lead" size={60} isLocked={busy} detail={from && from !== "lead" ? "Drop here to replace the lead" : "Leads this project and talks to you"}>{edit(lead)}</BotCard>
        </Zone>
        <span aria-hidden className="team-line" />
        <section aria-label="Helpers">
          <h3>Helpers<small>The lead can give them work</small></h3>
          <Zone place="helper" from={from} className="mt-2">
            {helpers.length === 0 ? <div className="team-empty">Drag a bot here to help the lead</div> : (
              <div className="team-slots">{helpers.map((manager) => (
                <BotCard key={manager.id} manager={manager} place="helper" isLocked={busy} detail={manager.skills.join(", ") || (team.assignments.some((row) => row.manager === manager.id && row.project !== project) ? elsewhere(manager) : "Only on this project")}>
                  <button type="button" disabled={busy} aria-label={`Make ${manager.name} the lead`} onClick={() => move(manager, "helper", "lead")}>Make lead</button>
                  <button type="button" disabled={busy} aria-label={`Remove ${manager.name} from this project`} onClick={() => move(manager, "helper", "free")}>Remove</button>
                  {edit(manager)}
                  {managers.gone.has(manager.id) && <button type="button" onClick={() => managers.createAgent(manager.id)}>Create agent</button>}
                </BotCard>
              ))}</div>
            )}
          </Zone>
        </section>
        {managers.error && <p role="alert" className="text-sm text-[var(--orbit-danger)]">{managers.error}</p>}
        {moved && <div role="status" className="team-note"><span>{moved.text}</span>{moved.undo && <Button type="button" size="orbit" variant="outline" disabled={busy} onClick={() => void run(moved.undo!, null)}>Undo</Button>}</div>}
        {edited && <section key={edited.id} ref={showForm} aria-label={`Edit ${edited.name}`}><h3>Edit {edited.name}</h3><EditBot key={botKey(edited)} manager={edited} editRules={!leadsAny(edited)} managers={managers} done={() => setEditing(null)} /></section>}
        <section aria-label="Your bots">
          <h3>Your bots<small>Not on this project</small></h3>
          <Zone place="free" from={from} className="mt-2">
            {free.length === 0 ? <div className="team-empty">{from === "helper" ? "Drop here to take it off the project" : "All your bots are on this project"}</div> : (
              <div className="team-slots">{free.map((manager) => (
                <BotCard key={manager.id} manager={manager} place="free" isLocked={busy} detail={elsewhere(manager)}>
                  <button type="button" disabled={busy} aria-label={`Make ${manager.name} the lead`} onClick={() => move(manager, "free", "lead")}>Make lead</button>
                  <button type="button" disabled={busy} aria-label={`Add ${manager.name} as a helper`} onClick={() => move(manager, "free", "helper")}>Add helper</button>
                  {edit(manager)}
                </BotCard>
              ))}</div>
            )}
          </Zone>
          <form className="team-new" onSubmit={(event) => {
            event.preventDefault();
            const made = name.trim();
            if (!made || busy) return;
            if (team.managers.some((manager) => manager.name.toLowerCase() === made.toLowerCase())) return setMoved({ text: `You already have a bot with the name ${made}.` });
            void run({ action: "add", project, name: made }, null).then((isSaved) => isSaved && setName(""));
          }}>
            <input className="rounded-xl border bg-background px-3 py-1.5 text-sm" value={name} maxLength={60} placeholder="Name of a new bot" aria-label="Name of a new bot" onChange={(event) => setName(event.target.value)} />
            <Button type="submit" size="orbit" variant="outline" disabled={busy || !name.trim()}>Create helper</Button>
          </form>
        </section>
      </div>
      {/* The window clips and shifts what is inside it, so the held bot is drawn on the page. */}
      {createPortal(<DragOverlay zIndex={1000} dropAnimation={null}>{heldBot && <div className="team-bot" data-held=""><Look manager={heldBot} detail={elsewhere(heldBot)} size={40} /></div>}</DragOverlay>, document.body)}
    </DndContext>
  );
}

/** One window for every project. The chat list, the chat and the Crew page open it. */
export function TeamWindowHost() {
  const project = useOpenTeam();
  return project === null ? null : <TeamWindow project={project} />;
}

function TeamWindow({ project }: { readonly project: string }) {
  const bots = useBots();
  const bot = bots.find((row) => row.project === project);
  if (!bot) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) openTeam(null); }}>
      <DialogPopup className="team-window max-w-5xl sm:min-h-[min(44rem,86dvh)]">
        <DialogHeader>
          <DialogTitle className="truncate pe-8">Team of {bot.projectName}</DialogTitle>
          <DialogDescription>Drag a bot to its place, or use its buttons.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {bots.length > 1 && (
            <nav aria-label="Projects" className="team-projects">{bots.map((row) => (
              <button key={row.project} type="button" aria-current={row.project === project ? "page" : undefined} onClick={() => openTeam(row.project)}>{row.projectName}</button>
            ))}</nav>
          )}
          <TeamBoard key={project} bot={bot} bots={bots} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
