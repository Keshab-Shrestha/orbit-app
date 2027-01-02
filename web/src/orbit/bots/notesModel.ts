export interface Note {
  readonly title: string;
  /** ISO time, when the heading is a time that Orbit wrote. */
  readonly at: string | null;
  readonly lines: ReadonlyArray<string>;
}

/** The line that Orbit puts at the top of each new file. */
const INTRO = "Orbit and the bot of this project keep these notes";
const WRITTEN_AT = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC$/;

/** Splits the notes file at its `##` headings. Dated notes come newest first, after the ones without a date. */
export function readNotes(text: string): ReadonlyArray<Note> {
  const notes: Array<{ title: string; at: string | null; lines: string[] }> = [];
  for (const line of text.split("\n").map((row) => row.trim())) {
    if (line === "" || line.startsWith("# ") || line.startsWith(INTRO)) continue;
    if (line.startsWith("## ")) {
      const title = line.slice(3);
      const time = WRITTEN_AT.exec(title);
      notes.push({ title, at: time ? `${time[1]}T${time[2]}:00Z` : null, lines: [] });
    } else {
      if (notes.length === 0) notes.push({ title: "General", at: null, lines: [] });
      notes.at(-1)!.lines.push(line);
    }
  }
  const dated = notes.filter((note) => note.at !== null && note.lines.length > 0);
  return [...notes.filter((note) => note.at === null), ...dated.toSorted((a, b) => b.at!.localeCompare(a.at!))];
}
