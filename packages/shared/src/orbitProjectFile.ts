import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { OrbitProjectFile, ORBIT_PROJECT_FILE_SCHEMA_URL } from "@orbit/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const OrbitProjectFileFromJson = fromLenientJson(OrbitProjectFile);

const decodeOrbitProjectFile = Schema.decodeExit(OrbitProjectFileFromJson);

export function parseOrbitProjectFile(contents: string): OrbitProjectFile | null {
  const decoded = decodeOrbitProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildOrbitProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(OrbitProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: ORBIT_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
