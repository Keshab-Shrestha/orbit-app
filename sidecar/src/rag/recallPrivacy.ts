export const unsafe =
  /(?:\b(?:password|passphrase|api[ _-]?key|secret|authorization|access[ _-]?token)\s*[:=]|-----BEGIN [^-]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|\bBearer\s+\S+|do not (?:share|recall)|don't (?:share|recall))/i;
