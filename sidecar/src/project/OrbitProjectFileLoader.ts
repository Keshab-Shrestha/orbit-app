import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ORBIT_PROJECT_FILE_NAME, type OrbitProjectFile } from "@orbit/contracts";
import { OrbitProjectFileFromJson } from "@orbit/shared/orbitProjectFile";

const decodeOrbitProjectFileJson = Schema.decodeEffect(OrbitProjectFileFromJson);

export class OrbitProjectFileLoadError extends Schema.TaggedError<OrbitProjectFileLoadError>()(
  "OrbitProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${ORBIT_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class OrbitProjectFileLoader extends Context.Service<
  OrbitProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<OrbitProjectFile>>;
  }
>()("orbit/project/OrbitProjectFileLoader") {}

const logOrbitProjectFileLoadError = (error: OrbitProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: OrbitProjectFileLoader["Service"]["load"] = Effect.fn("OrbitProjectFileLoader.load")(
    function* (workspaceRoot) {
      const filePath = path.join(workspaceRoot, ORBIT_PROJECT_FILE_NAME);
      const raw = yield* fileSystem.readFileString(filePath).pipe(
        Effect.asSome,
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound"
              ? Effect.succeed(Option.none<string>())
              : logOrbitProjectFileLoadError(
                  new OrbitProjectFileLoadError({
                    operation: "read",
                    workspaceRoot,
                    filePath,
                    cause: error,
                  }),
                ).pipe(Effect.as(Option.none<string>())),
        }),
      );
      if (Option.isNone(raw)) {
        return Option.none<OrbitProjectFile>();
      }
      return yield* decodeOrbitProjectFileJson(raw.value).pipe(
        Effect.asSome,
        Effect.catchTags({
          SchemaError: (error) =>
            logOrbitProjectFileLoadError(
              new OrbitProjectFileLoadError({
                operation: "decode",
                workspaceRoot,
                filePath,
                cause: error,
              }),
            ).pipe(Effect.as(Option.none<OrbitProjectFile>())),
        }),
      );
    },
  );

  return OrbitProjectFileLoader.of({ load });
});

export const layer = Layer.effect(OrbitProjectFileLoader, make);
