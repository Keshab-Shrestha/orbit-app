import { activeDialog } from "./voiceDialog";
import { voiceTargetRevision } from "./voiceActions";

let last:
  | {
      node: HTMLElement;
      at: number;
      direction: number;
      href: string;
      revision: symbol;
      dialog: Element | null;
    }
  | undefined;

// Only a short-lived scroll can repeat. Never replay a command, approval or click.
export function localNavigation(command: string): string | null {
  const prior = last;
  last = undefined;
  const repeat = ["again", "a little more", "scroll again"].includes(command);
  if (!repeat && !["scroll down", "scroll up"].includes(command)) return null;
  const dialog = activeDialog();
  const root =
    dialog ??
    document.querySelector<HTMLElement>("[data-activity-scroll]") ??
    document.querySelector<HTMLElement>("[data-settings-page-scroll]") ??
    document.querySelector("main") ??
    document.body;
  const usable = (el: HTMLElement) =>
    el.clientHeight > 0 &&
    el.scrollHeight > el.clientHeight + 1 &&
    /auto|scroll/.test(getComputedStyle(el).overflowY) &&
    !el.closest(
      "[hidden],[inert],[aria-hidden=true],[data-screen-voice],[data-orbit-voice-controls],article,pre,[contenteditable=true]",
    );
  const candidates = [root, ...root.querySelectorAll<HTMLElement>("*")].filter(usable);
  let node: HTMLElement | undefined;
  let direction = command === "scroll up" ? -1 : 1;
  if (repeat) {
    if (
      !prior ||
      performance.now() - prior.at > 15000 ||
      prior.href !== location.href ||
      prior.dialog !== dialog ||
      prior.revision !== voiceTargetRevision() ||
      !candidates.includes(prior.node)
    )
      return "Say scroll up or scroll down on this screen first.";
    node = prior.node;
    direction = prior.direction;
  } else {
    const focused = candidates.filter((n) => n.contains(document.activeElement)).at(-1);
    const largest = candidates.sort(
      (a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
    )[0];
    node = focused ?? largest;
  }
  if (!node) return "No scrolling area here.";
  const before = node.scrollTop;
  node.scrollBy({
    top: direction * node.clientHeight * (command === "a little more" ? 0.3 : 0.65),
    behavior: "instant",
  });
  if (node.scrollTop === before) return direction > 0 ? "At the bottom." : "At the top.";
  last = {
    node,
    at: performance.now(),
    direction,
    href: location.href,
    revision: voiceTargetRevision(),
    dialog,
  };
  return direction > 0 ? "Scrolled down." : "Scrolled up.";
}
