// Turns chat text (markdown) into plain sentences a voice can read. Pure functions, no engine.
// Ideas from the old ARK app's toSpeakable and splitSentences (ADR-029, ADR-065).

/** Inline code longer than this is not read: a spoken hash or command is noise. */
export const MAX_SPOKEN_INLINE_CODE = 40;
/** A sentence longer than this is cut at a comma or space so one synthesis call stays short. */
export const MAX_SENTENCE_CHARS = 300;
/** The spoken stand-in for a fenced code block. */
export const CODE_BLOCK_PHRASE = "code block";

/** "src/app/core.ts" becomes "core.ts". The extension starts with a letter, so "3/4.5" stays. */
const shortenPaths = (text: string) =>
  text.replace(/(?:[\w.@-]+\/)+([\w-]+\.[A-Za-z]\w{0,5})\b/g, "$1");

export function cleanTextForSpeech(text: string): string {
  const spoken = text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, `\n${CODE_BLOCK_PHRASE}.\n`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/(?:www\.)?([^/\s]+)\S*/g, "$1")
    .replace(/`([^`\n]+)`/g, (_match, code: string) =>
      code.length <= MAX_SPOKEN_INLINE_CODE ? code : " ",
    )
    .split(/\n+/)
    .map((line) =>
      shortenPaths(/^\s*\|/.test(line) ? "" : line)
        .replace(/^\s*(?:[-*_]\s*){3,}$/, "")
        .replace(/^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+|>\s*)/, "")
        .replace(/^\[[ xX]\]\s*/, "")
        .replace(/(\*\*|__|\*|`|~~)/g, "")
        .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}‍️]/gu, "")
        .trim(),
    )
    .filter(Boolean)
    .map((line) => (/[.!?:;,。！？]$/.test(line) ? line : `${line}.`))
    .join(" ")
    .replace(/\s+([.,!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  // A lone full stop would be read as a click.
  return /[\p{L}\p{N}]/u.test(spoken) ? spoken : "";
}

const cutLong = (sentence: string): string[] => {
  if (sentence.length <= MAX_SENTENCE_CHARS) return [sentence];
  const window = sentence.slice(0, MAX_SENTENCE_CHARS);
  const at = Math.max(window.lastIndexOf(", "), window.lastIndexOf(" "));
  const cut = at > MAX_SENTENCE_CHARS / 3 ? at + 1 : MAX_SENTENCE_CHARS;
  return [sentence.slice(0, cut).trim(), ...cutLong(sentence.slice(cut).trim())];
};

/** Splits clean text into sentences. Short fragments such as "Dr." merge into a neighbour. */
export function splitSentences(text: string): string[] {
  const parts = text
    .replace(/\s+/g, " ")
    .trim()
    // A "." between two digits (3.14, 10.30) does not end a sentence. CJK stops end one.
    .match(/(?:[^.!?。！？]|(?<=\d)\.(?=\d))+(?:[.!?。！？]+["')\]」』]*|$)/g);
  if (!parts) return [];
  const sentences: string[] = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const last = sentences.length - 1;
    if (last >= 0 && (part.length < 8 || sentences[last]!.length < 8)) sentences[last] += ` ${part}`;
    else sentences.push(part);
  }
  return sentences.flatMap(cutLong);
}
