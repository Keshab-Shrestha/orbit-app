import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/**
 * The folder that holds `scratch`, where chats without a project work. It is the data folder, unless ORBIT_SCRATCH_HOME
 * names another one: a copy that runs from source keeps its data inside the checkout, and scratch must be outside it.
 */
export const scratchHome = (baseDir: string): string => process.env.ORBIT_SCRATCH_HOME?.trim() || baseDir;

const isOrbitAppBundleDir = (segment: string): boolean =>
  segment === "dev.orbit.app" || /^dev\.[a-z0-9-]+\.island$/i.test(segment);

/**
 * Resolves symlinks on the nearest existing ancestor of `target` so paths like
 * `.../legacy.bundle.id/scratch` canonicalize to `.../dev.orbit.app/scratch` even
 * when `scratch/` itself has been deleted.
 */
export const canonicalizeWithExistingAncestor = Effect.fn(
  "scratchPath.canonicalizeWithExistingAncestor",
)(function* (fileSystem: FileSystem.FileSystem, path: Path.Path, target: string) {
  const resolved = path.resolve(target);
  let probe = resolved;
  for (;;) {
    const real = yield* fileSystem
      .realPath(probe)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (real !== undefined) {
      const tail = path.relative(probe, resolved);
      return tail === "" ? real : path.resolve(real, tail);
    }
    const parent = path.dirname(probe);
    if (parent === probe) return resolved;
    probe = parent;
  }
});

export function isSameOrWithinCanonical(
  path: Path.Path,
  candidateCanonical: string,
  rootCanonical: string,
): boolean {
  const relative = path.relative(rootCanonical, candidateCanonical);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

/**
 * Also recognizes `<parent>/<legacy-bundle>/scratch/...` when a legacy bundle dir
 * (such as `legacy.bundle.id`) has the same parent directory as `scratchRoot`.
 */
function hasLegacyBundlePrefix(
  path: Path.Path,
  candidateResolved: string,
  rootResolved: string,
): boolean {
  const rootBundleDir = path.dirname(rootResolved);
  const sharedParent = path.dirname(rootBundleDir);
  const rootLeaf = path.basename(rootResolved);
  const rootBundleName = path.basename(rootBundleDir);
  if (rootLeaf !== "scratch" || !isOrbitAppBundleDir(rootBundleName)) {
    return false;
  }
  const relToParent = path.relative(sharedParent, candidateResolved);
  if (
    relToParent === "" ||
    relToParent === ".." ||
    relToParent.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relToParent)
  ) {
    return false;
  }
  const segments = relToParent.split(path.sep);
  return (
    segments.length >= 2 &&
    segments[0] !== undefined &&
    isOrbitAppBundleDir(segments[0]) &&
    segments[1] === "scratch"
  );
}

export const isScratchPath = Effect.fn("scratchPath.isScratchPath")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  scratchRoot: string | null | undefined,
  target: string | null | undefined,
) {
  if (!scratchRoot || !target) return false;
  const [canonicalTarget, canonicalRoot] = yield* Effect.all([
    canonicalizeWithExistingAncestor(fileSystem, path, target),
    canonicalizeWithExistingAncestor(fileSystem, path, scratchRoot),
  ]);
  return (
    isSameOrWithinCanonical(path, canonicalTarget, canonicalRoot) ||
    hasLegacyBundlePrefix(path, path.resolve(target), path.resolve(scratchRoot))
  );
});

export const isSameScratchRoot = Effect.fn("scratchPath.isSameScratchRoot")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  scratchRoot: string | null | undefined,
  candidate: string | null | undefined,
) {
  if (!scratchRoot || !candidate) return false;
  const [canonicalCandidate, canonicalRoot] = yield* Effect.all([
    canonicalizeWithExistingAncestor(fileSystem, path, candidate),
    canonicalizeWithExistingAncestor(fileSystem, path, scratchRoot),
  ]);
  if (canonicalCandidate === canonicalRoot) return true;
  if (!hasLegacyBundlePrefix(path, path.resolve(candidate), path.resolve(scratchRoot))) {
    return false;
  }
  return path.basename(path.resolve(candidate)) === "scratch";
});

/**
 * Recreates `target` with `mkdir -p` only when it resolves inside Orbit's managed
 * scratch root (including legacy bundle symlinks). Never creates arbitrary folders.
 */
export const restoreScratchPathIfMatched = Effect.fn(
  "scratchPath.restoreScratchPathIfMatched",
)(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  scratchRoot: string | null | undefined,
  target: string | null | undefined,
): Effect.fn.Return<boolean> {
  if (!scratchRoot || !target) return false;
  if (!(yield* isScratchPath(fileSystem, path, scratchRoot, target))) {
    return false;
  }
  const existing = yield* fileSystem.stat(target).pipe(
    Effect.map((info) => info.type),
    Effect.orElseSucceed(() => null),
  );
  if (existing === "Directory") return true;
  if (existing !== null) return false;
  return yield* fileSystem.makeDirectory(target, { recursive: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
});
