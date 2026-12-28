import { cleanResult, grouped, independent, type IntelligenceReport, type WorkResult } from "@orbit/shared/agentPerformance";

export function providerInsights(rows: WorkResult[], providers: IntelligenceReport["providers"]) {
  const ready = new Set(providers.filter(p => p.ready).map(p => p.instance));
  const pressure = grouped(rows.filter(r => r.instance), r => r.instance!).flatMap(group => {
    const recent = group.slice().sort((a,b) => b.ended - a.ended).slice(0,10);
    const limits = recent.filter(r => r.limited).length;
    const failures = recent.filter(r => r.outcome === "provider" && !r.limited).length;
    return limits || failures ? [{instance: recent[0]!.instance!, limits, failures, size: recent.length}] : [];
  });
  const options = grouped(rows, r => JSON.stringify([r.project,r.agent,r.category,r.instance])).flatMap(group => {
    const basis = group[0]!;
    if (!basis.instance || !ready.has(basis.instance)) return [];
    const measured = grouped(independent(group), r => r.model).flatMap(samples => {
      const durations = samples.flatMap(r => cleanResult(r) && r.durationMs !== null && r.durationMs > 0 ? [r.durationMs] : []).sort((a,b) => a-b);
      if (durations.length < 3) return [];
      const middle = Math.floor(durations.length / 2);
      const median = (durations[middle]! + durations[Math.floor((durations.length - 1) / 2)]!) / 2;
      return [{model: samples[0]!.model, median,
        count: durations.length, rate: samples.filter(cleanResult).length / samples.length}];
    }).sort((a,b) => a.median-b.median);
    const fast = measured[0];
    const slow = fast && measured.find(other => other.rate <= fast.rate && other.median > fast.median * 1.25);
    return fast && slow ? [{project:basis.project, agent:basis.agent, category:basis.category, instance:basis.instance, fast, slow}] : [];
  });
  return {pressure, options};
}
