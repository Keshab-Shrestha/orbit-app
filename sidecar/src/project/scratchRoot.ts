// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { scratchHome } from "./scratchPath.ts";

const realPath = (path: string): string => {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return NodePath.resolve(path);
  }
};

/** Tells if a folder is the one that holds the chats without a project. That entry is not a project, so it has no bot. */
export const scratchCheck = (baseDir: string): ((root: string) => boolean) => {
  const scratch = realPath(NodePath.join(scratchHome(baseDir), "scratch"));
  return (root) => realPath(root) === scratch;
};
