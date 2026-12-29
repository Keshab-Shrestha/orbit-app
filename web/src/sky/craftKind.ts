/** What the shape of a craft says about the work of an agent. */
export type CraftKind = "scope" | "dish" | "sat" | "pod" | "lander" | "rocket";
/** A manager is a station, a project is a base, and an agent has the craft of its work. */
export type CraftShape = CraftKind | "station" | "base";

const WORK: ReadonlyArray<readonly [CraftKind, RegExp]> = [
  // Telescope: looks and finds.
  ["scope", /research|discover|analy|strateg|market|metric|monitor|track|interview|reader|plan/],
  // Dish: sends words out.
  ["dish", /writ|edit|document|translat|content|newsletter|blog|script|copy|chat|memory|notes/],
  // Satellite: shapes and pictures.
  ["sat", /design|\bux\b|visual|illustrat|brand|motion|video|accessib/],
  // Capsule: checks that the crew is safe.
  ["pod", /review|audit|test|\bqa\b|\bbug|debug|security|privacy|proof|quality|verif/],
  // Lander: builds.
  ["lander", /engineer|build|code|coding|front.?end|back.?end|database|\bsql\b|\bapi|develop|implement|perform|data|fix|release|deploy|automat|integrat|\bci\b/],
];

/** The first word that names a kind of work decides. Without one, the agent is a rocket. */
export function craftKind(work: string): CraftKind {
  const text = work.toLowerCase();
  const found = WORK.map(([kind, words]) => ({ kind, at: text.search(words) })).filter(({ at }) => at >= 0);
  return found.toSorted((a, b) => a.at - b.at)[0]?.kind ?? "rocket";
}
