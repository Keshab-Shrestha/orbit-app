// Suppress the full utterance when a recognizable credential appears. Do not
// send its value to the speech service or put it into a command receipt.
const sensitive = /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:bearer\s+\S+|(?:password|passphrase|api[ _-]?key|secret|access[ _-]?token|authorization)\s*(?:[:=]|is\b)\s*\S+)|\b(?:sk-[a-z\d_-]{16,}|gh[pousr]_[a-z\d]{20,}|github_pat_\w{20,}|AKIA[A-Z\d]{16})/i;

export function spokenText(text: string): string {
  return sensitive.test(text) ? "Sensitive content hidden. Review it on screen." : text;
}
