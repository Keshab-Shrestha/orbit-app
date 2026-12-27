// While a chord is being recorded, key events must not run app shortcuts (Cmd+... etc.).
// `beginChordCapture` sets a flag that shortcut code may read, and swallows key events in the capture phase.
// Browser capture reads the events from its own window listener, which still runs (only propagation stops).

let active = 0;

const swallow = (event: KeyboardEvent) => {
  event.preventDefault();
  event.stopPropagation();
};

/** True while any chord field records. App shortcuts should ignore keys then. */
export const isChordCaptureActive = () => active > 0;

/** Starts a capture guard. Call the returned function once when the capture ends. */
export function beginChordCapture(target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
  if (active === 0) {
    target.addEventListener("keydown", swallow, true);
    target.addEventListener("keyup", swallow, true);
  }
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active -= 1;
    if (active === 0) {
      target.removeEventListener("keydown", swallow, true);
      target.removeEventListener("keyup", swallow, true);
    }
  };
}
