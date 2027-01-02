const LEAVE_MS = 150;

/** A card that the owner decided goes away before the list closes the gap. Gives a way back for a decision that failed. */
export async function leave(card: HTMLElement | null, to = "translateY(-12px)"): Promise<() => void> {
  if (!card || document.hidden) return () => undefined;
  const isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const gone: Keyframe = isCalm ? { opacity: 0 } : { opacity: 0, transform: to, filter: "blur(4px)" };
  const exit = card.animate([{}, gone], { duration: LEAVE_MS, easing: "ease-out", fill: "forwards" });
  await exit.finished.catch(() => undefined);
  return () => exit.cancel();
}
