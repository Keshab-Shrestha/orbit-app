import { useState, type ReactNode } from "react";

import type { OrbitQuery } from "../api";
import { Button } from "../../components/ui/button";
import { EmptyState, LoadState } from "../ui";

export { ErrorLine } from "../ui";

export { Field } from "../knowledge/controls";
export { SelectBox, TextArea, TextInput } from "../ui/fields";

/** Shows loading and error text, or the data. */
export function QueryView<T>({
  query,
  children,
  what,
}: {
  readonly query: OrbitQuery<T>;
  readonly children: (data: T) => ReactNode;
  /** Plain name of the thing, for the messages. */
  readonly what: string;
}) {
  if (query.status === "loading") {
    return (
      <LoadState>Loading {what}…</LoadState>
    );
  }
  if (query.status === "error") {
    return (
      <div role="alert">
        <EmptyState
          title={`Could not load ${what}`}
          description={query.error.message}
          action={
            <Button size="orbit" variant="outline" onClick={query.reload}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }
  return <>{children(query.data)}</>;
}

/** Local state for a one-shot action: busy flag and last error text. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    let done = true;
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      done = false;
    }
    setBusy(false); // no `finally`: the React Compiler does not support it
    return done;
  };
  return { busy, error, run, clearError: () => setError(null) };
}
