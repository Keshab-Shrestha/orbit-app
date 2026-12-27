// Usage.total is cumulative for a thread. Usage.last can describe only the last model call.
export const USAGE_FIELDS = ['inputTokens','cachedInputTokens','cacheWriteInputTokens','outputTokens','reasoningOutputTokens','totalTokens'];

export function turnUsageDelta(total, previous = {}) {
  const counts = {};
  for (const field of USAGE_FIELDS) {
    const current = total?.[field], before = previous[field] ?? 0;
    if (current === undefined) { counts[field] = null; continue; }
    if (!Number.isSafeInteger(current) || !Number.isSafeInteger(before) || current < before || before < 0) {
      throw new Error(`Invalid cumulative usage counter: ${field}`);
    }
    counts[field] = current - before;
  }
  const input = counts.inputTokens, read = counts.cachedInputTokens, write = counts.cacheWriteInputTokens;
  if (input !== null && read !== null && read > input) throw new Error('Cached input exceeds input.');
  if (input !== null && read !== null && write !== null && read + write > input) throw new Error('Cache reads and writes exceed input.');
  return {
    ...counts,
    uncachedInputIncludingWrites: input === null || read === null ? null : input - read,
    ordinaryInputTokens: input === null || read === null || write === null ? null : input - read - write,
    cacheReadFraction: input > 0 && read !== null ? read / input : null,
  };
}
