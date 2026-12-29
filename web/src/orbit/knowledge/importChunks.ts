export interface SourceChunk { title: string; body: string; origin: string }

export function* sourceChunks(path: string, title: string, text: string): Generator<SourceChunk> {
  const source = path.slice(-400).replace(/^[\uDC00-\uDFFF]/, "").replace(/[\r\n\t]/g, " ");
  const name = title.slice(0, 165).replace(/[\uD800-\uDBFF]$/, "").replace(/[\r\n\t]/g, " ");
  const ends: number[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + 40000);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    ends.push(end);
    start = end;
  }
  let start = 0;
  for (const [i, end] of ends.entries()) {
    const suffix = ` · ${i + 1}/${ends.length}`;
    yield {
      title: name + (ends.length > 1 ? suffix : ""),
      body: `Source · ${source}\n\n${text.slice(start, end)}`,
      origin: source + suffix,
    };
    start = end;
  }
}
