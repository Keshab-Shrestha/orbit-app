/** Pure parts of useOrbitQuery: which response may land, and which stored state still belongs to the current load. */

/** Hands out tickets. Only the newest ticket is current, so an older response cannot overwrite a newer one. */
export function createTicketCounter() {
  let latest = 0;
  return {
    next: (): number => ++latest,
    isCurrent: (ticket: number): boolean => ticket === latest,
    /** Makes every open ticket stale, for example when the effect is cleaned up. */
    invalidate: (): void => {
      latest += 1;
    },
  };
}

export interface Stored<S> {
  readonly owner: unknown;
  readonly key: string;
  readonly state: S;
}

/** The stored state when it belongs to this load and key, else `loading`. */
export function stateFor<S, L>(stored: Stored<S>, owner: unknown, key: string, loading: L): S | L {
  return stored.owner === owner && stored.key === key ? stored.state : loading;
}
