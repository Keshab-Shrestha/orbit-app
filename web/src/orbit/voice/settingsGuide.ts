import { searchSettings } from "../../components/settings/settingsSearch";
import { normalizeSpeech } from "./voiceActions";

export function guidanceQuery(input: string) {
  const text = normalizeSpeech(input);
  const query = text.match(
    /^(?:where do i (?:change|adjust|find|set)|where is|guide me to|show me how to change|show me the) (?:my |the )?(.+)$/,
  )?.[1];
  if (!query) return;
  const aliases: Record<string, string> = {
    font: "interface font",
    "monospace font": "code font",
    "dark mode": "color scheme",
    "light mode": "color scheme",
    "text spacing": "interface density",
    "mic test": "test microphone",
  };
  return Object.hasOwn(aliases, query) ? aliases[query] : query;
}
export function settingsMatches(query: string, items?: Parameters<typeof searchSettings>[1]) {
  const matches = searchSettings(query, items).filter((item) => !item.movedTo);
  const exact = matches.filter((item) => normalizeSpeech(item.title) === query);
  return exact.length ? exact : matches;
}
