import { useEffect, useReducer, useRef } from "react";

import {
  channelUrl,
  ComputerChannel,
  initialChannelState,
  reduceChannel,
  type ComputerChannelState,
  type SocketLike,
} from "./computerChannel";

export interface ComputerChannelHandle {
  readonly state: ComputerChannelState;
  readonly halt: () => boolean;
  readonly dismiss: () => void;
}

// One page only: a module-level guard keeps a second mounted host (hot reload, tests) from opening a second socket.
let mounted = 0;

/** Opens `/__orbit/computer` with reconnect and backoff. The hook never answers a card by itself. */
export function useComputerChannel(): ComputerChannelHandle {
  const [state, dispatch] = useReducer(reduceChannel, initialChannelState);
  const channel = useRef<ComputerChannel | null>(null);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- owns the socket for the life of the root component
  useEffect(() => {
    if (mounted > 0 || typeof WebSocket === "undefined") return;
    mounted += 1;
    const next = new ComputerChannel(
      {
        createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now(),
        url: channelUrl(window.location),
      },
      dispatch,
    );
    channel.current = next;
    next.start();
    return () => {
      next.stop();
      channel.current = null;
      mounted -= 1;
    };
  }, []);

  return {
    state,
    halt: () => channel.current?.halt() ?? false,
    dismiss: () => dispatch({ type: "dismiss" }),
  };
}
