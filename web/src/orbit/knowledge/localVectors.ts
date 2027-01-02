/** Saved whole-note vectors by note id. Empty when there is no index yet. */
export async function savedVectors(signal: AbortSignal) {
  const saved = new Map<string, { updatedAt: number; vector: Float32Array }>();
  const response = await fetch("/api/rag/note-vectors", { method: "POST", signal, redirect: "error" });
  if (!response.ok) return saved;
  const buffer = await response.arrayBuffer();
  const length = new DataView(buffer).getUint32(0, true);
  const rows = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as [string, number][];
  const floats = new Float32Array(buffer, 4 + length);
  const size = floats.length / (rows.length || 1);
  for (const [i, [id, updatedAt]] of rows.entries())
    saved.set(id, { updatedAt, vector: floats.subarray(i * size, (i + 1) * size) });
  return saved;
}

export async function localVectors(inputs: readonly string[], signal: AbortSignal, background = false) {
  const vectors: Float32Array[] = [];
  for (let offset = 0; offset < inputs.length; offset += 12) {
    const texts = inputs.slice(offset, offset + 12);
    const response = await fetch("/api/rag/local-links", {
      method: "POST",
      signal,
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts, background }),
    });
    if (background && response.status === 429 && response.headers.get("Retry-After") === "10") {
      await new Promise<void>((done, reject) => {
        signal.throwIfAborted();
        const abort = () => {
          window.clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = window.setTimeout(() => {
          signal.removeEventListener("abort", abort);
          done();
        }, 10000);
        signal.addEventListener("abort", abort, { once: true });
      });
      offset -= 12;
      continue;
    }
    if (!response.ok) throw new Error("Local embedding unavailable");
    const { vectors: batch } = (await response.json()) as { vectors: number[][] };
    if (batch.length !== texts.length) throw new Error("Incomplete batch");
    for (const row of batch) vectors.push(Float32Array.from(row));
  }
  return vectors;
}
