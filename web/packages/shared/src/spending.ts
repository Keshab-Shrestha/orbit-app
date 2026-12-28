export type Limits = { tokens: number; dollars: number; perMillion: number };

export function reserveEstimate(characters: number, samples: readonly number[]) {
  const known = samples.filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);
  const input = Math.ceil(characters / 3);
  return Math.max(input + 512, known[Math.ceil(known.length * 0.75) - 1] ?? input + 2048);
}

export function admission(limits: Limits, spent: number, pending: number, next: number) {
  const total = spent + pending + next;
  const dollars = (total * limits.perMillion) / 1e6;
  const reason =
    limits.tokens && total > limits.tokens
      ? "token limit"
      : limits.dollars && (!(limits.perMillion > 0) || dollars > limits.dollars)
        ? "estimated spend limit"
        : "";
  return reason
    ? `Waiting for budget · ${spent} recorded + ${pending} reserved + about ${next} more tokens would exceed the ${reason}.`
    : "";
}
