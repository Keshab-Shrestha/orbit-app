import type { TaskRunSkillContext } from "@orbit/contracts";

export function RunSkills({ context }: { readonly context?: TaskRunSkillContext | undefined }) {
  return (
    <section aria-label="Orbit skills" className="space-y-1.5 text-xs">
      <h4 className="text-sm font-semibold">Orbit skills</h4>
      {context?.included.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Skills included in this run">
          {context.included.map((skill) => (
            <li key={skill.id} className="rounded-md border border-border bg-muted/60 px-2 py-1 [overflow-wrap:anywhere]">
              {skill.name}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{context ? "No Orbit skills were included." : "No skill record for this run."}</p>
      )}
      {context?.inactive ? <p className="text-muted-foreground">{context.inactive} assigned {context.inactive === 1 ? "skill stayed" : "skills stayed"} inactive after relevance and duplicate checks.</p> : null}
      {context?.route && <details className="text-muted-foreground">
        <summary className="cursor-pointer break-words">Model · {context.route.model}</summary>
        <p className="break-words">{context.route.instance} · {context.route.reason}</p>
      </details>}
      {context && context.omitted > 0 && (
        <p className="text-muted-foreground">{context.omitted} assigned {context.omitted === 1 ? "skill was" : "skills were"} unavailable or did not fit in the run context.</p>
      )}
    </section>
  );
}
