// A small Markdown reader for notes and SKILL.md previews. It makes data, never HTML.
export type MdBlock =
  | { readonly t: "meta"; readonly lines: ReadonlyArray<string> }
  | { readonly t: "h"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly t: "p"; readonly text: string }
  | { readonly t: "ul" | "ol"; readonly items: ReadonlyArray<string> }
  | { readonly t: "code"; readonly text: string };

export type MdInline =
  | { readonly t: "text"; readonly text: string }
  | { readonly t: "bold"; readonly text: string }
  | { readonly t: "code"; readonly text: string }
  | { readonly t: "link"; readonly title: string };

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^(#{1,3})\s+(.*)$/;

export function parseMarkdown(source: string): ReadonlyArray<MdBlock> {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let at = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      blocks.push({ t: "meta", lines: lines.slice(1, end).filter((line) => line.trim() !== "") });
      at = end + 1;
    }
  }
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const heading = HEADING.exec(line);
    if (line.trim() === "") {
      at += 1;
    } else if (line.startsWith("```")) {
      const end = lines.findIndex((candidate, index) => index > at && candidate.startsWith("```"));
      const stop = end === -1 ? lines.length : end;
      blocks.push({ t: "code", text: lines.slice(at + 1, stop).join("\n") });
      at = stop + 1;
    } else if (heading) {
      blocks.push({
        t: "h",
        level: Math.min(3, (heading[1] ?? "#").length) as 1 | 2 | 3,
        text: (heading[2] ?? "").trim(),
      });
      at += 1;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const pattern = BULLET.test(line) ? BULLET : NUMBERED;
      const items: string[] = [];
      while (at < lines.length && pattern.test(lines[at] ?? "")) {
        items.push((pattern.exec(lines[at] ?? "")?.[1] ?? "").trim());
        at += 1;
      }
      blocks.push({ t: pattern === BULLET ? "ul" : "ol", items });
    } else {
      const paragraph: string[] = [];
      while (
        at < lines.length &&
        (lines[at] ?? "").trim() !== "" &&
        !HEADING.test(lines[at] ?? "") &&
        !BULLET.test(lines[at] ?? "") &&
        !NUMBERED.test(lines[at] ?? "") &&
        !(lines[at] ?? "").startsWith("```")
      ) {
        paragraph.push((lines[at] ?? "").trim());
        at += 1;
      }
      blocks.push({ t: "p", text: paragraph.join(" ") });
    }
  }
  return blocks;
}

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\])/g;

/** Splits one line into text, **bold**, `code` and [[links]]. */
export function parseInline(text: string): ReadonlyArray<MdInline> {
  return text
    .split(INLINE)
    .filter((part) => part !== "")
    .map((part): MdInline => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return { t: "bold", text: part.slice(2, -2) };
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return { t: "code", text: part.slice(1, -1) };
      }
      if (part.startsWith("[[") && part.endsWith("]]")) {
        return { t: "link", title: part.slice(2, -2).trim() };
      }
      return { t: "text", text: part };
    });
}
