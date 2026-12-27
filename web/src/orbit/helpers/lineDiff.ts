// A line diff for the improvement panel. Plain LCS on lines: texts are at most 64 KB, and a side with more than MAX_LINES lines is not compared.

export type DiffRow =
  | { readonly kind: "same" | "add" | "del"; readonly text: string }
  | { readonly kind: "skip"; readonly count: number };

export const MAX_LINES = 2000;
const CONTEXT = 2;

const split = (text: string): string[] => (text === "" ? [] : text.split("\n"));

function compare(a: string[], b: string[]): Array<Exclude<DiffRow, { kind: "skip" }>> {
  // Keep only the middle that differs: the common head and tail need no table.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const n = midA.length;
  const m = midB.length;
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const rows: Array<Exclude<DiffRow, { kind: "skip" }>> = a.slice(0, head).map((text) => ({ kind: "same", text }));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) rows.push({ kind: "same", text: midA[i++]! }), j++;
    else if (i < n && (j === m || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) rows.push({ kind: "del", text: midA[i++]! });
    else rows.push({ kind: "add", text: midB[j++]! });
  }
  return rows.concat(a.slice(a.length - tail).map((text) => ({ kind: "same", text })));
}

/** Rows that turn `oldText` into `newText`. A run of unchanged lines longer than twice the context shows as one `skip` row. */
export function lineDiff(oldText: string, newText: string): DiffRow[] {
  const a = split(oldText);
  const b = split(newText);
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return [...(oldText === "" ? [] : [{ kind: "del" as const, text: oldText }]), ...(newText === "" ? [] : [{ kind: "add" as const, text: newText }])];
  }
  const rows = compare(a, b);
  const out: DiffRow[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.kind !== "same") {
      out.push(rows[i++]!);
      continue;
    }
    let end = i;
    while (end < rows.length && rows[end]!.kind === "same") end++;
    const run = rows.slice(i, end) as Array<{ kind: "same"; text: string }>;
    const keepStart = i === 0 ? 0 : CONTEXT;
    const keepEnd = end === rows.length ? 0 : CONTEXT;
    if (run.length > 2 * CONTEXT + 1) {
      out.push(...run.slice(0, keepStart), { kind: "skip", count: run.length - keepStart - keepEnd }, ...run.slice(run.length - keepEnd));
    } else out.push(...run);
    i = end;
  }
  return out;
}
