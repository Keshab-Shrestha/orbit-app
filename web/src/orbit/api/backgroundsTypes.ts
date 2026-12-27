// The pictures the owner keeps as files in `~/.orbit/backgrounds/`. Matches the Backgrounds contract (REST /backgrounds).

export interface BackgroundFile {
  readonly name: string;
  readonly size: number;
  /** Epoch ms. */
  readonly modifiedAt: number;
}

export interface BackgroundsApi {
  /** The picture files, as the service lists them. */
  list(): Promise<ReadonlyArray<BackgroundFile>>;
  /** Store a picture. The service picks the final name (it never overwrites) and refuses a wrong type or size. */
  add(file: Blob, suggestedName: string): Promise<BackgroundFile>;
  /** Delete one picture. Rejects with `not_found` for an unknown name. */
  remove(name: string): Promise<void>;
}

/** Same-origin url of one picture; the session cookie goes with it. */
export const backgroundImageUrl = (name: string): string => `/orbit/api/backgrounds/${encodeURIComponent(name)}`;

/** The most the service keeps: files, and bytes per file. */
export const MAX_BACKGROUND_FILES = 50;
export const MAX_BACKGROUND_BYTES = 12_582_912;
