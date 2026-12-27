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
