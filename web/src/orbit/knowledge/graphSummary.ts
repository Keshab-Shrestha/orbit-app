export function graphSummary(notes: number, links: number) {
  return `${notes} graph ${notes === 1 ? "note" : "notes"} · ${links} ${links === 1 ? "link" : "links"}`;
}
