/** The topics of the skill shelf, in reading order. The first match on the name wins, then on the first words of the description. */
const TOPICS: ReadonlyArray<readonly [string, RegExp]> = [
  ["Design", /design|\bui\b|\bux\b|brand|banner|slide|styl|impeccable|canvas|logo|css/],
  ["Video and motion", /video|hyperframes|motion|media|animation|shorts|img2|audio|image/],
  ["Testing and review", /test|\bqa\b|eval|audit|verif|regression|quality|gate|review|santa|click-path/],
  ["Agents and memory", /agent|memory|context|learning|council|loop|prompt|skill|orchestrat|team|retrieval|compact/],
  ["Code and projects", /code|\bgit\b|repo|error|architecture|config|hook|ecc|docs|graph|develop|rules|legacy|windows|deploy/],
  ["Planning and writing", /plan|product|growth|writ|research|market|note|decision/],
];
const REST = "Other skills";

const topicOf = (name: string, description: string) => {
  const match = (text: string) => TOPICS.find(([, words]) => words.test(text.toLowerCase()))?.[0];
  return match(name) ?? match(description.slice(0, 120)) ?? REST;
};

/** Groups skills by topic. A topic with one skill joins the last group, so the shelf has no lonely rows. */
export function groupByTopic<T extends { readonly name: string; readonly description: string }>(skills: ReadonlyArray<T>) {
  const groups = new Map<string, T[]>([...TOPICS.map(([topic]) => [topic, []] as [string, T[]]), [REST, []]]);
  for (const skill of skills) groups.get(topicOf(skill.name, skill.description))!.push(skill);
  const rest = groups.get(REST)!;
  for (const [topic, items] of groups)
    if (topic !== REST && items.length === 1) {
      rest.push(items[0]!);
      groups.delete(topic);
    }
  return [...groups]
    .filter(([, items]) => items.length > 0)
    .map(([topic, items]) => ({ topic, items: items.toSorted((a, b) => a.name.localeCompare(b.name)) }));
}
