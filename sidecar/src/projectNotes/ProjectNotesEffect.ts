import type { ProjectId, ReadProjectNotesResult } from "@orbit/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ProjectService } from "../project/ProjectService.ts";
import { notesContext, readNotes, saveNote } from "./ProjectNotes.ts";

// ADR-181 (S3). The notes of a project, found from the project of a chat.

/**
 * The folder of a project, or null when there is none or the project service is not there (a test, a remote chat).
 * A failure of the lookup is a null too: the notes are a help, and no chat may fail for them.
 */
export const workspaceRootOf = (projectId: ProjectId) =>
  Effect.serviceOption(ProjectService).pipe(
    Effect.flatMap((service) =>
      Option.isNone(service)
        ? Effect.succeed(null)
        : service.value.getById(projectId).pipe(
            Effect.map((project) => (Option.isSome(project) ? project.value.workspaceRoot : null)),
            Effect.catchCause((cause) => Effect.logWarning("the folder of the project could not be read", cause).pipe(Effect.as(null))),
          ),
    ),
  );

const NO_NOTES = { exists: false, text: "", truncated: false } as const;

/**
 * ADR-181 (S7b). The notes of a project for the window. A project with no folder, or a notes folder that is a link, gives a `problem` and no text.
 * It never fails: the side panel must not break because of a file. It only reads, with the same link and size rules as the tool.
 */
export const readProjectNotesResult = (
  projects: Pick<ProjectService["Service"], "getById">,
  projectId: ProjectId,
): Effect.Effect<ReadProjectNotesResult> =>
  projects.getById(projectId).pipe(
    Effect.map((project) => (Option.isSome(project) ? project.value.workspaceRoot : null)),
    Effect.catchCause(() => Effect.succeed(null)),
    Effect.flatMap((root): Effect.Effect<ReadProjectNotesResult> => {
      if (root === null) return Effect.succeed({ ...NO_NOTES, problem: "no_folder" });
      return Effect.promise(() => readNotes(root)).pipe(
        Effect.map((read): ReadProjectNotesResult => {
          if (read.ok) return { exists: read.exists, text: read.text, truncated: read.truncated, problem: null };
          const problem = read.reason === "no_folder" || read.reason === "unsafe_path" ? read.reason : "unreadable";
          return { ...NO_NOTES, problem };
        }),
      );
    }),
  );

/** The block of notes for a prompt, or an empty text. */
export const notesBlock = (projectId: ProjectId) =>
  workspaceRootOf(projectId).pipe(Effect.flatMap((root) => (root === null ? Effect.succeed("") : Effect.promise(() => notesContext(root)))));

/** Orbit writes a note by itself. A project with no folder has no notes. No work may fail for a note. */
export const saveProjectNote = Effect.fn("projectNotes.save")(
  function* (projectId: ProjectId, text: string) {
    const root = yield* workspaceRootOf(projectId);
    if (root === null) return;
    const at = DateTime.toDateUtc(yield* DateTime.now);
    if (!(yield* Effect.promise(() => saveNote(root, text, at)))) yield* Effect.logWarning("A project note was not saved", { projectId });
  },
  Effect.catchCause((cause) => Effect.logWarning("A project note was not saved", cause)),
);
