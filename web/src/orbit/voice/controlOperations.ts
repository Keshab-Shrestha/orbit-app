import { spokenText } from "./spokenText";
import { normalizeSpeech } from "./voiceActions";

// Keep control activation inside the mounted application UI. Never treat a
// project document, rendered message or a plugin surface as a trusted form.
const outside =
  'iframe,article,pre,[contenteditable],[data-message-id],[data-slot="toast"],[data-screen-voice],[data-orbit-voice-controls],.phone-voice,[data-speech-action="manual"]';
const protectedField =
  /password|passphrase|credential|secret|token|api[ _-]?key|private key|recovery code|one.time|authorization|signature|pairing code|pin code|mcp json/i;
export function privateField(node: HTMLElement, name: string) {
  return (
    node.matches(
      'input[type=password],input[type=file],[autocomplete*="password"],[autocomplete=one-time-code],[autocomplete^="cc-"]',
    ) ||
    protectedField.test(
      [name, node.id, node.getAttribute("name"), node.getAttribute("placeholder")].join(" "),
    )
  );
}
export function modeFor(node: HTMLElement, name: string) {
  if (node.closest(outside) || node.matches(":disabled,[aria-disabled=true],[data-disabled]"))
    return "Focus";
  if (
    node.matches(
      '[data-speech-action="local"],button[role="tab"],summary,[data-slot="dialog-close"],[data-slot$="-popup"] > button[aria-label="Close"]',
    )
  )
    return "Choose";
  if (
    !node.closest(
      '[data-settings-page-scroll],[data-app-modal],[data-slot="dialog-popup"],[data-slot="alert-dialog-popup"],[data-slot="sheet-popup"],[data-slot="select-popup"],[data-slot="menu-popup"],[data-slot="combobox-popup"],[data-slot="popover-popup"][role="dialog"],[data-theme-editor-panel],dialog[open]',
    )
  )
    return "Focus";
  if (privateField(node, name) || node.matches("a,[download]")) return "Focus";
  if (node.matches("[readonly],[aria-readonly=true]")) return "Focus";
  if (node instanceof HTMLSelectElement) return node.multiple ? "Focus" : "Options";
  if (node.matches('input[role="combobox"]:not([readonly])')) return "Edit";
  if (
    node.matches(
      '[data-slot="select-trigger"],[aria-haspopup="menu"],[aria-haspopup="listbox"],[aria-expanded]:not([role="switch"])',
    )
  )
    return "Choose";
  if (
    node.matches(
      "input:not([type]),input:is([type=text],[type=search],[type=number],[type=range],[type=time],[type=date],[type=url],[type=email],[type=tel],[type=datetime-local]),textarea",
    )
  )
    return "Edit";
  if (
    node.matches(
      'button,[role="button"],[role="option"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="radio"],[role="switch"],[role="checkbox"],input[type=checkbox],input[type=radio]',
    )
  )
    return "Review";
  return "Focus";
}
export function indexOfSpoken(value: string) {
  const word = normalizeSpeech(value);
  const units =
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
      " ",
    );
  const [tens, ones, ...rest] = word.split(/[ -]/);
  if (/^\d+$/.test(word)) return Number(word) - 1;
  if (units.includes(word)) return units.indexOf(word) - 1;
  const ten = [
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
  ].indexOf(tens ?? "");
  const one = ones ? units.indexOf(ones) : 0;
  return ten < 0 || one < 0 || one > 9 || rest.length ? -1 : (ten + 2) * 10 + one - 1;
}

export type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export const fieldNode = (n: HTMLElement): n is Field =>
  n instanceof HTMLInputElement ||
  n instanceof HTMLSelectElement ||
  n instanceof HTMLTextAreaElement;
export function fieldText(node: Field) {
  return node instanceof HTMLSelectElement ? (node.selectedOptions[0]?.label ?? "") : node.value;
}
export function validValue(node: Field, value: string) {
  if (spokenText(value) !== value) return "Enter sensitive content directly.";
  if (node instanceof HTMLSelectElement) {
    return Array.from(node.options).some((o) => !o.matches(":disabled") && o.value === value)
      ? null
      : "Choose an available option.";
  }
  if (node.maxLength >= 0 && value.length > node.maxLength)
    return "Use at most " + node.maxLength + " characters.";
  const copy = node.cloneNode(false) as HTMLInputElement | HTMLTextAreaElement;
  copy.value = value;
  if (copy.value !== value || !copy.validity.valid)
    return copy.validationMessage || "Check the value, range and step.";
  return null;
}
// Use the element's native setter so React sees a change and the same form
// handler applies permissions, validation and persistence as a pointer edit.
export function writeField(node: Field, value: string) {
  const error = validValue(node, value);
  if (error) return error;
  const proto =
    node instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : node instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (!setter) return "This field requires direct entry.";
  setter.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
  node.blur();
  return "Change submitted. Check the field for validation.";
}
