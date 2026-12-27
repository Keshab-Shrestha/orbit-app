// Report shared web handler coverage separately from native or microphone acceptance.
export function auditShortcuts(bindings, mappings, tests) {
  const keys = new Set(bindings);
  const mapped = new Set(mappings);
  const required = new Set(tests);
  const errors = [];
  for (const id of new Set([...keys, ...required, ...mapped])) {
    if (!keys.has(id)) errors.push("web / desktop webview · unknown action " + id);
    if (!mapped.has(id)) errors.push("web / desktop webview · missing mapping " + id);
    if (!required.has(id)) errors.push("web / desktop webview · missing corpus case " + id);
  }
  const rows = [...keys].sort().map(id => ({
    id, family: id.split(".")[0], mapped: mapped.has(id), corpus: required.has(id),
    webInteraction: "unverified", desktopInteraction: "unverified",
  }));
  return { errors, rows };
}
