// The web side of the managers: who is on each project, what each manager learned, and who leads.
import { AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { desktopHost } from "../desktopHost.ts";
import { botRequest } from "../bots/ProjectBots.ts";
import * as ServerConfig from "../config.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import { bootManagers } from "./ManagerBoot.ts";
import { lessonScores } from "./LessonScore.ts";
import { countRatings, LESSONS_MAX } from "./ManagerGrowth.ts";
import { managerRegistryLock } from "./ManagerIdentity.ts";

const NAME_MAX = 60;
const SPECIALISTS_MAX = 10;
const Id = Schema.String.check(Schema.isMaxLength(200));
const Name = Schema.String.check(Schema.isMaxLength(NAME_MAX));
const Rules = Schema.String.check(Schema.isMaxLength(4000));
const Lines = Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(200));
const Request = Schema.Struct({
  action: Schema.Literals(["list", "new", "assign", "raise", "add", "remove", "lead", "link", "decide"]),
  /** What a decision is about. Without it, a preference. For a skill, `preference` holds its id. */
  kind: Schema.optional(Schema.Literals(["preference", "lesson", "skill", "lead"])),
  personality: Schema.optional(Schema.String.check(Schema.isMaxLength(600))),
  lessons: Schema.optional(Lines),
  agent: Schema.optional(Id),
  /** What Orbit wrote into the soul of that agent. */
  soul: Schema.optional(Schema.String.check(Schema.isMaxLength(60_000))),
  preference: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  approve: Schema.optional(Schema.Boolean),
  project: Schema.optional(Id),
  /** The project whose lead moves (assign). */
  from: Schema.optional(Id),
  manager: Schema.optional(Id),
  name: Schema.optional(Name),
  rules: Schema.optional(Rules),
  skills: Schema.optional(Lines),
  preferences: Schema.optional(Lines),
});

const refuse = (error: string) => HttpServerResponse.jsonUnsafe({ error }, { status: 400 });

export const managerHttpRoute = HttpRouter.add("POST", "/api/rag/managers", Effect.gen(function* () {
  yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true, AuthOrchestrationOperateScope);
  if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
  const input = yield* HttpServerRequest.schemaBodyJson(Request);
  const { stateDir } = yield* ServerConfig.ServerConfig;
  let listed = yield* botRequest({ action: "list" });
  if (!listed) return refuse("The project bots are not available.");
  const boot = () =>
    bootManagers(stateDir, listed!.bots.map((bot) => ({ projectId: bot.project, name: bot.name, rules: bot.rules })));
  let registry = boot().registry;

  // A crash can happen after recording a lead change but before the bot save
  // completes. Finish that idempotent save before accepting another change.
  for (const pending of registry.pendingLeadSyncsList()) {
    if (!listed.bots.some((bot) => bot.project === pending.projectId)) {
      continue;
    }
    const recovered = yield* botRequest({ action: "save", project: pending.projectId, name: pending.name, rules: pending.rules });
    if (!recovered) return refuse("A manager assignment could not be recovered. Its pending record was preserved for retry.");
    listed = recovered;
    registry.finishLeadSync(pending.projectId);
  }
  const target = listed.bots.find((bot) => bot.project === input.project);
  const source = listed.bots.find((bot) => bot.project === input.from);
  const openProjects = new Set(listed.bots.map((bot) => bot.project));
  const hasNameCollision = (projectId: string, managerId: string, name: string, removeManagerId?: string) =>
    registry.managersForProject(projectId).some((manager) =>
      manager.id !== managerId && manager.id !== removeManagerId && manager.name.trim().toLowerCase() === name.trim().toLowerCase());

  // Persist the intended lead and its bot sync before changing the project bot.
  if (input.action === "new" || input.action === "assign" || input.action === "lead") {
    if (!target) return refuse("This project is not available yet. Try again.");
    let next: { readonly managerId: string; readonly name: string; readonly rules: string; readonly removeManagerId?: string };
    if (input.action === "new") {
      const current = registry.leadForProject(target.project);
      if (!current) return refuse("This project has no lead manager to rename.");
      next = { managerId: current.id, name: input.name?.trim() || target.name, rules: target.rules };
    } else if (input.action === "assign") {
      const selected = input.manager ? registry.find(input.manager) : source ? registry.leadForProject(source.project) : null;
      if (!selected) return refuse("That manager is not available.");
      const old = registry.leadForProject(target.project);
      const name = input.manager ? selected.name : source!.name;
      const rules = input.manager ? selected.rules : source!.rules;
      next = { managerId: selected.id, name, rules, ...(old && old.id !== selected.id ? { removeManagerId: old.id } : {}) };
    } else {
      const chosen = registry.managersForProject(target.project).find((m) => m.id === input.manager);
      if (!chosen) return refuse("That manager is not on this project.");
      next = { managerId: chosen.id, name: chosen.name, rules: chosen.rules };
    }
    if (next.name.length > NAME_MAX) return refuse("Give this manager a shorter name first, 60 characters at most.");
    if (hasNameCollision(target.project, next.managerId, next.name, next.removeManagerId)) {
      return refuse(`${next.name} is already used by another manager on this project.`);
    }
    registry.stageLeadSync(target.project, next.managerId, next.name, next.rules, next.removeManagerId);
    const saved = yield* botRequest({ action: "save", project: target.project, name: next.name, rules: next.rules });
    if (!saved) return refuse("The lead change is saved as pending and will be retried when this project is available.");
    listed = saved;
    registry.finishLeadSync(target.project);
  }

  // Manager changes are serialized so two project moves cannot overwrite one another.
  registry = boot().registry;
  if (input.action === "raise") {
    const manager = input.manager ? registry.find(input.manager) : null;
    if (!manager) return refuse("That manager is not available.");
    const name = input.name?.trim();
    if (input.name !== undefined && !name) return refuse("Give this manager a name.");
    if (name !== undefined && name !== manager.name && registry.projectsForManager(manager.id).some((row) =>
      openProjects.has(row.projectId) && hasNameCollision(row.projectId, manager.id, name))) {
      return refuse(`${name} is already used by another manager on one of this manager's projects.`);
    }
    if ((input.lessons?.length ?? 0) > LESSONS_MAX) return refuse(`A bot keeps ${LESSONS_MAX} lessons at most.`);
    // The rules of a lead are the rules of the project bot. They change there.
    const leads = registry.projectsForManager(manager.id).some((row) => row.lead);
    registry.profile(manager.id, {
      ...(name === undefined ? {} : { name }),
      ...(input.personality === undefined ? {} : { personality: input.personality }),
      ...(input.lessons === undefined ? {} : { lessons: input.lessons }),
      ...(input.skills === undefined ? {} : { skills: input.skills }),
      ...(input.preferences === undefined ? {} : { preferences: input.preferences }),
      ...(!leads && input.rules !== undefined ? { rules: input.rules } : {}),
    });
  } else if (input.action === "link") {
    if (!input.manager || !input.agent || !registry.find(input.manager)) return refuse("That manager is not available.");
    registry.link(input.manager, input.agent, input.soul ?? "");
  } else if (input.action === "decide" && input.kind === "lead") {
    // Yes is the action "lead". This is the no.
    if (!target || !input.manager || !registry.find(input.manager)) return refuse("That bot is not available.");
    registry.declineLead(input.manager, target.project);
  } else if (input.action === "decide" && input.kind === "skill") {
    const problem = registry.decideSkill(input.preference ?? "", input.approve === true);
    if (problem) return refuse(problem);
  } else if (input.action === "decide" && input.kind === "lesson") {
    const problem = input.manager && registry.find(input.manager)
      ? registry.decideLesson(input.manager, input.preference ?? "", input.approve === true) : "That manager is not available.";
    if (problem) return refuse(problem);
  } else if (input.action === "decide") {
    if (!input.manager || !registry.find(input.manager) || !registry.decide(input.manager, input.preference ?? "", input.approve === true))
      return refuse("That preference is not waiting any more.");
  } else if (input.action === "add") {
    if (!target) return refuse("This project is not available yet. Try again.");
    const on = registry.managersForProject(target.project);
    const known = input.manager ? registry.find(input.manager) : null;
    const name = (known?.name ?? input.name ?? "").trim();
    if (input.manager && !known) return refuse("That manager is not available.");
    if (!name) return refuse("Give the specialist a name.");
    // A retry after a successful assignment is already complete.
    if (known && on.some((m) => m.id === known.id)) {
      // Keep the existing assignment and its lead status unchanged.
    } else {
      const sameName = on.find((m) => m.name.toLowerCase() === name.toLowerCase());
      if (sameName && (input.manager || sameName.lead)) return refuse(`${name} is on this project already.`);
      if (!sameName) {
        if (on.filter((m) => !m.lead).length >= SPECIALISTS_MAX) return refuse(`A project takes ${SPECIALISTS_MAX} specialists at most.`);
        if (known) registry.assign(known.id, target.project, false);
        else registry.createAssigned(name, input.rules?.trim() ?? "", target.project, false);
      }
    }
  } else if (input.action === "remove") {
    if (!target) return refuse("This project is not available yet. Try again.");
    const row = registry.managersForProject(target.project).find((m) => m.id === input.manager);
    if (!row || row.lead) return refuse("Only a specialist can leave a project.");
    registry.unassign(row.id, target.project);
  }

  // A new helper or a new lead changes who gets the lessons that went well.
  if (target && ["add", "lead", "assign"].includes(input.action)) registry.shareProven(target.project);

  // Finish name writes staged by this request. They are idempotent and remain
  // in the registry if a project bot is temporarily unavailable.
  for (const pending of registry.pendingLeadSyncsList()) {
    if (!listed.bots.some((bot) => bot.project === pending.projectId)) continue;
    const recovered = yield* botRequest({ action: "save", project: pending.projectId, name: pending.name, rules: pending.rules });
    if (!recovered) return refuse("A manager rename is saved as pending and will be retried when its project is available.");
    listed = recovered;
    registry.finishLeadSync(pending.projectId);
  }

  const bots = listed.bots;
  // The bot's name and rules are the truth. A bot that no longer matches a shared lead gets its own.
  const open = new Set(listed.bots.map((bot) => bot.project));
  for (const bot of bots) {
    const lead = registry.leadForProject(bot.project);
    if (!lead || (lead.name === bot.name && lead.rules === bot.rules)) continue;
    if (registry.projectsForManager(lead.id).filter((row) => row.lead && open.has(row.projectId)).length === 1) registry.teach(lead.id, bot.name, bot.rules);
    else {
      const own = registry.create(bot.name, bot.rules);
      registry.inherit(lead, own.id);
      registry.assign(own.id, bot.project, true);
      // The shared one leaves, so its rules do not stay on this project.
      registry.unassign(lead.id, bot.project);
    }
  }

  return HttpServerResponse.jsonUnsafe({
    managers: registry.list().map((manager) => {
      const { id, name, rules, skills, preferences, proposals, agentId, synced, personality, lessons, lessonProposals, jobs } = manager;
      return { id, name, rules, skills, preferences, proposals: proposals ?? [], personality: personality ?? "", lessons: lessons ?? [], lessonProposals: lessonProposals ?? [],
        lessonScores: lessonScores(manager), taught: Object.keys(manager.taught ?? {}), jobs: countRatings(jobs ?? []), ...(agentId ? { agentId, synced: synced ?? "" } : {}) };
    }),
    learnedSkills: registry.allSkills(),
    promotions: registry.promotions().filter((row) => open.has(row.project)),
    assignments: registry.links().filter((row) => open.has(row.projectId))
      .map((row) => ({ project: row.projectId, manager: row.managerId, lead: row.lead })),
  }, { headers: { "Cache-Control": "no-store" } });
}).pipe(managerRegistryLock.withPermit));
