import { cleanResult, grouped, independent, type WorkResult } from "@orbit/shared/agentPerformance";

export const day = 86400000;
export const ratio = (n: number, d: number) =>
  d ? Math.round((100 * n) / d) + "% (" + n + "/" + d + ")" : "—";
export const success = (rows: WorkResult[]) => rows.filter(cleanResult).length;
export const summary = (rows: WorkResult[]) => ratio(success(rows), rows.length);
export const time = (ms: number | null) =>
  ms === null
    ? "—"
    : ms < 60000
      ? Math.round(ms / 1000) + "s"
      : ms < 3600000
        ? Math.round(ms / 60000) + "m"
        : (ms / 3600000).toFixed(1) + "h";
export const average = (rows: WorkResult[], field: "tokens" | "durationMs" | "cost") => {
  const known = rows.flatMap((r) => (r[field] === null ? [] : [r[field]]));
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};
const key = (...values: unknown[]) => JSON.stringify(values);
export const modelKey = (r: WorkResult) => key(r.instance, r.model, r.category);
export const modelName = (r: WorkResult) =>
  [r.model, r.instance, r.category].filter(Boolean).join(" · ");

export function regressions(rows: WorkResult[], now: number) {
  const alerts: string[] = [];
  for (const group of grouped(
    rows.filter((r) => r.eligible),
    (r) => key(r.project, r.agent, r.instance, r.requested, r.category),
  )) {
    const latest = group[0]!;
    const past = group.find((r) => r.version && latest.version && r.version !== latest.version);
    const other = group.find((r) => r.model !== latest.model);
    const compare = past
      ? (r: WorkResult) => (r.version === latest.version ? 1 : r.version === past.version ? -1 : 0)
      : other
        ? (r: WorkResult) => (r.model === latest.model ? 1 : r.model === other.model ? -1 : 0)
        : (r: WorkResult) => (r.ended >= now - 7 * day ? 1 : r.ended >= now - 14 * day ? -1 : 0);
    const before = independent(group.filter((r) => compare(r) < 0));
    const roots = new Set(before.map((r) => r.root));
    const after = independent(group.filter((r) => compare(r) > 0 && !roots.has(r.root)));
    if (Math.min(before.length, after.length) < 4) continue;
    const reason = past
      ? "Provider " + past.version + " → " + latest.version
      : other
        ? other.model + " → " + latest.model
        : "Previous 7 days → latest 7 days";
    const changes: string[] = [];
    if (success(before) / before.length - success(after) / after.length >= 0.2)
      changes.push("verified first pass " + summary(before) + " → " + summary(after));
    for (const field of ["durationMs", "tokens"] as const) {
      const a = before.filter((r) => r[field] !== null && r.accepted),
        b = after.filter((r) => r[field] !== null && r.accepted);
      const x = average(a, field),
        y = average(b, field);
      if (x && y && a.length >= 4 && b.length >= 4 && y >= 1.5 * x)
        changes.push(
          (field === "tokens" ? "tokens" : "duration") +
            " up " +
            Math.round((y / x - 1) * 100) +
            "% (" +
            a.length +
            " → " +
            b.length +
            " measured)",
        );
    }
    if (changes.length)
      alerts.push(modelName(latest) + " · " + reason + " · " + changes.join(" · "));
  }
  return alerts;
}

export function skills(
  rows: WorkResult[],
  person: (id: string) => string,
  project: (id: string) => string,
) {
  const all = rows.filter((r) => r.eligible && r.context);
  const reports: Array<{ label: string; detail: string; review: boolean }> = [];
  const combinations: string[] = [];
  for (const group of grouped(all, (r) =>
    key(r.project, r.agent, r.category, r.instance, r.model),
  )) {
    const sets = new Map<string, WorkResult[]>();
    const names = new Map<string, string>();
    for (const r of group) {
      for (const s of r.context ?? []) {
        names.set(s.id, s.name);
        const list = sets.get(s.id) ?? [];
        if (list[list.length - 1] !== r) list.push(r);
        sets.set(s.id, list);
      }
    }
    const setsByFrequency = [...sets].sort((a, b) => b[1].length - a[1].length);
    for (const [index, [id, included]] of setsByFrequency.entries()) {
      const s = included.map((r) => r.context!.find((c) => c.id === id)!);
      const chars = s.flatMap((c) => (c.characters === null ? [] : [c.characters]));
      const without = independent(group.filter((r) => !included.includes(r)));
      const withSkill = independent(
        included.filter((r) => !without.some((p) => p.root === r.root)),
      );
      const comparable = Math.min(withSkill.length, without.length) >= 4;
      const gap = comparable
        ? success(without) / without.length - success(withSkill) / withSkill.length
        : 0;
      const label = [
        names.get(id),
        person(group[0]!.agent),
        project(group[0]!.project),
        group[0]!.category,
        group[0]!.model,
      ].join(" · ");
      const detail = [
        s.length + " inclusions",
        s.filter((c) => c.reported).length + " reported uses",
        chars.length
          ? Math.round(chars.reduce((a, b) => a + b, 0) / chars.length).toLocaleString() +
            " characters on average (" +
            chars.length +
            " measured)"
          : "Size unavailable",
        comparable
          ? "Verified first pass with " + summary(withSkill) + " · without " + summary(without)
          : "Insufficient comparison evidence",
        gap >= 0.2
          ? "Review for deactivation"
          : gap <= -0.2
            ? "Stronger results with this skill"
            : "",
      ]
        .filter(Boolean)
        .join(" · ");
      reports.push({ label, detail, review: gap >= 0.2 });
      if (index >= 12 || included.length < 3) continue;
      for (const [second, others] of setsByFrequency.slice(index + 1, 12)) {
        const both = independent(included.filter((r) => others.includes(r)));
        if (both.length < 3) continue;
        const single = independent(
          group.filter(
            (r) =>
              included.includes(r) !== others.includes(r) && !both.some((b) => b.root === r.root),
          ),
        );
        const repeated = both.filter((r) => r.corrected || r.issue).length;
        const overlap =
          both.length >= 0.9 * Math.max(independent(included).length, independent(others).length);
        const conflict =
          single.length >= 3 &&
          repeated >= 2 &&
          success(both) / both.length + 0.2 <= success(single) / single.length;
        const result = conflict
          ? "Review possible conflict"
          : overlap
            ? "Review overlap"
            : success(both) / both.length >= 0.8
              ? "Strong pairing"
              : "";
        if (result)
          combinations.push(
            names.get(id) +
              " + " +
              names.get(second) +
              " · " +
              group[0]!.category +
              " · " +
              result +
              " · together " +
              summary(both) +
              (single.length >= 3 ? " · separately " + summary(single) : ""),
          );
      }
    }
  }
  return { reports: reports.sort((a, b) => Number(b.review) - Number(a.review)), combinations };
}

export function teams(rows: WorkResult[], name: (id: string) => string) {
  const families = grouped(
    rows.filter((r) => r.eligible),
    (r) => key(r.project, r.root),
  );
  const teamResults = families.flatMap((group) => {
    const ids = [...new Set(group.map((r) => r.agent))].sort();
    if (ids.length < 2) return [];
    return [
      {
        team: ids.map(name).join(" + "),
        group: key(group[0]!.project, ids),
        ok: group.every((r) => cleanResult(r)),
      },
    ];
  });
  return grouped(teamResults, (r) => r.group)
    .filter((g) => g.length >= 3)
    .map(
      (g) =>
        g[0]!.team +
        " · all observed tasks verified first pass on " +
        ratio(g.filter((r) => r.ok).length, g.length) +
        " parent tasks",
    );
}

export function automation(
  rows: WorkResult[],
  tasks: readonly { id: string; title: string }[],
  name: (id: string) => string,
) {
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const suggestions: string[] = [];
  for (const g of grouped(
    rows.filter((r) => cleanResult(r) && (r.recipe || titles.has(r.task))),
    (r) =>
      key(
        r.project,
        r.category,
        r.recipe ?? titles.get(r.task)?.toLowerCase().replace(/\d+/g, "#").trim(),
      ),
  )) {
    const count = independent(g).length;
    if (count < 3) continue;
    const first = g[0]!;
    suggestions.push(
      name(first.project) +
        " · " +
        (first.recipe ?? titles.get(first.task)) +
        " · " +
        count +
        " verified repeats. Consider a reusable workflow.",
    );
  }
  return suggestions;
}
