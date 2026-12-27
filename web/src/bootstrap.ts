import { showBootError } from "./lib/bootError";
import { isChunkLoadError, reloadOnceForChunkLoadError } from "./lib/chunkReloadGuard";

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
void import("./main")
  .catch((error: unknown) => {
    // A paired browser can still have the old index when the desktop bundle changes.
    // main's preload handler isn't installed yet. Retry only the import, never startup.
    if (
      (isChunkLoadError(error) ||
        (error instanceof Error && error.message.startsWith("Unable to preload CSS"))) &&
      reloadOnceForChunkLoadError(
        () => window.sessionStorage,
        () => window.setTimeout(() => window.location.reload(), 1500),
      )
    ) {
      return;
    }
    throw error;
  })
  .then((entry) => entry?.startup)
  .catch(showBootError);
