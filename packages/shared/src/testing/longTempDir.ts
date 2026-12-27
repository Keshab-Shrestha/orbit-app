// @effect-diagnostics nodeBuiltinImport:off - runs once at test setup, outside any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as HostProcess from "../HostProcess.ts";

// Canonical temp paths avoid Windows 8.3 names and macOS /var -> /private/var mismatches.
if (HostProcess.Platform.defaultValue() === "win32") {
  try {
    const longForm = NodeFS.realpathSync.native(NodeOS.tmpdir());
    process.env.TEMP = longForm;
    process.env.TMP = longForm;
  } catch {}
}

if (HostProcess.Platform.defaultValue() === "darwin") {
  process.env.TMPDIR = NodeFS.realpathSync.native(NodeOS.tmpdir());
}
