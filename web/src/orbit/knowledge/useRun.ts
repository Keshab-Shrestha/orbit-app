import { useCallback, useState } from "react";

/** Runs one async action at a time. Reports a failed action through `onError`. */
export function useRun(onError: (message: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(key: string, action: () => Promise<T>): Promise<T | undefined> => {
      setBusy(key);
      let result: T | undefined;
      try {
        result = await action();
      } catch (cause) {
        onError(cause instanceof Error ? cause.message.replace(/^Orbit:\s*/, "") : String(cause));
      }
      setBusy(null); // no `finally`: the React Compiler does not support it
      return result;
    },
    [onError],
  );
  return { busy, run };
}
