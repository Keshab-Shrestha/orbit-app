const intents = [
  ["google-drive", /\b(?:google drive|drive files?|shared folders?)\b/i],
  ["google-calendar", /\b(?:calendar|schedule (?:a |my )?(?:call|meeting))\b/i],
  ["google-meet", /\b(?:google meet|meet link)\b/i],
  ["gmail", /\b(?:gmail|email|inbox)\b/i],
  ["google-sheets", /\b(?:sheets|spreadsheet)\b/i],
  ["google-docs", /\bgoogle docs?\b/i],
  ["slack", /\b(?:slack|slack channel)\b/i],
  ["github", /\b(?:github|pull requests?)\b/i],
  ["higgsfield", /\b(?:higgs?field|hicksfield|generate (?:a )?video)\b/i],
  ["render", /\b(?:on render|render logs|render deployment)\b/i],
] as const;

export function pluginMatches<T extends {id:string;name:string;search:string}>(
  catalog: readonly T[], text: string,
) {
  const phrase = " " + text.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  const explicit = new Set<string>(intents.filter(([, pattern]) => pattern.test(phrase)).map(([id]) => id));
  return catalog.filter(row => {
    const name = row.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return explicit.has(row.id) || (name.length >= 4 && phrase.includes(" " + name + " "));
  });
}
