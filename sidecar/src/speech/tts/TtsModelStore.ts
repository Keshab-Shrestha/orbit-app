// @effect-diagnostics nodeBuiltinImport:off - plain Node file code; the service wraps it in Effect.
// @effect-diagnostics extendsNativeError:off - thrown inside promise code, never an Effect failure.
// Download, verify and mark the pinned Kokoro files. Same idea as SpeechModelStore: a file counts
// only after its SHA-256 matches the checked-in manifest, and a marker records that check.
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeFsp from "node:fs/promises";
import * as NodePath from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import manifestJson from "./kokoro-manifest.json" with { type: "json" };

export type ManifestFile = { readonly file: string; readonly size: number; readonly sha256: string };
export type TtsManifest = {
  readonly model: string;
  readonly revision: string;
  readonly license: string;
  readonly files: readonly ManifestFile[];
};

export const KOKORO_MANIFEST: TtsManifest = manifestJson;
export const KOKORO_TOTAL_BYTES = KOKORO_MANIFEST.files.reduce((sum, file) => sum + file.size, 0);
export const KOKORO_MODEL_FILE = "onnx/model_quantized.onnx";
const MARKER = ".verified";

export class TtsDownloadError extends Error {
  override readonly name = "TtsDownloadError";
  readonly reason: "status" | "size" | "verification" | "cancelled" | "network";
  constructor(reason: "status" | "size" | "verification" | "cancelled" | "network", message: string) {
    super(message);
    this.reason = reason;
  }
}

export type TtsDownloadProgress = {
  readonly onProgress?: (downloadedBytes: number) => void;
  readonly onVerifying?: () => void;
  readonly signal?: AbortSignal;
};

export type TtsModelStoreOptions = {
  /** Folder that receives the files, for example `<state>/speech/tts/kokoro`. */
  readonly directory: string;
  readonly manifest?: TtsManifest;
  /** Replaced in tests. */
  readonly fetch?: typeof fetch;
  /** Replaced in tests. */
  readonly baseUrl?: string;
};

const sha256File = async (file: string) => {
  const hash = NodeCrypto.createHash("sha256");
  await pipeline(NodeFs.createReadStream(file), hash);
  return hash.digest("hex");
};

export class TtsModelStore {
  readonly directory: string;
  readonly manifest: TtsManifest;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: TtsModelStoreOptions) {
    this.directory = options.directory;
    this.manifest = options.manifest ?? KOKORO_MANIFEST;
    this.fetchImpl = options.fetch ?? fetch;
    this.baseUrl = options.baseUrl ?? "https://huggingface.co";
  }

  path(file: string) {
    return NodePath.join(this.directory, file);
  }

  /** Cheap check for status polls: every file exists with the manifest size. Never hashes. */
  async isReady(): Promise<boolean> {
    for (const entry of this.manifest.files) {
      const info = await NodeFsp.stat(this.path(entry.file)).catch(() => undefined);
      if (!info?.isFile() || info.size !== entry.size) return false;
    }
    return true;
  }

  private async identity(): Promise<string | undefined> {
    const parts: string[] = [this.manifest.revision];
    for (const entry of this.manifest.files) {
      const info = await NodeFsp.stat(this.path(entry.file)).catch(() => undefined);
      if (!info?.isFile() || info.size !== entry.size) return undefined;
      parts.push(`${entry.file}:${info.size}:${Math.trunc(info.mtimeMs)}`);
    }
    return NodeCrypto.createHash("sha256").update(parts.join("\n")).digest("hex");
  }

  /**
   * The folder once every file matches the manifest hash. Hashes on first use and after any
   * file changes; later calls trust the marker. Returns undefined when a file is missing or wrong.
   */
  async verifiedDirectory(): Promise<string | undefined> {
    const identity = await this.identity();
    if (identity === undefined) return undefined;
    const recorded = await NodeFsp.readFile(this.path(MARKER), "utf8").catch(() => undefined);
    if (recorded === identity) return this.directory;
    for (const entry of this.manifest.files) {
      if ((await sha256File(this.path(entry.file))) !== entry.sha256) return undefined;
    }
    await NodeFsp.writeFile(this.path(MARKER), identity, { mode: 0o600 });
    return this.directory;
  }

  /** Downloads the files that are missing or wrong, checking each hash. Returns the folder. */
  async download(progress: TtsDownloadProgress = {}): Promise<string> {
    const { signal } = progress;
    await NodeFsp.mkdir(this.directory, { recursive: true });
    let done = 0;
    const report = () => progress.onProgress?.(done);
    for (const entry of this.manifest.files) {
      const target = this.path(entry.file);
      const info = await NodeFsp.stat(target).catch(() => undefined);
      if (info?.isFile() && info.size === entry.size && (await sha256File(target)) === entry.sha256) {
        done += entry.size;
        report();
        continue;
      }
      await NodeFsp.mkdir(NodePath.dirname(target), { recursive: true });
      const partial = `${target}.${NodeCrypto.randomUUID()}.part`;
      try {
        await this.fetchInto(entry, partial, signal, (bytes) => {
          progress.onProgress?.(done + bytes);
        });
        progress.onVerifying?.();
        if ((await sha256File(partial)) !== entry.sha256)
          throw new TtsDownloadError("verification", `Checksum mismatch for ${entry.file}.`);
        await NodeFsp.rename(partial, target);
      } finally {
        await NodeFsp.rm(partial, { force: true });
      }
      done += entry.size;
      report();
    }
    progress.onVerifying?.();
    const verified = await this.verifiedDirectory();
    if (!verified) throw new TtsDownloadError("verification", "Voice pack failed verification.");
    return verified;
  }

  private async fetchInto(
    entry: ManifestFile,
    partial: string,
    signal: AbortSignal | undefined,
    onBytes: (bytes: number) => void,
  ) {
    const url = `${this.baseUrl}/${this.manifest.model}/resolve/${this.manifest.revision}/${entry.file}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, { ...(signal ? { signal } : {}), redirect: "follow" });
    } catch (cause) {
      if (signal?.aborted) throw new TtsDownloadError("cancelled", "Download cancelled.");
      throw new TtsDownloadError("network", `Could not reach the model host: ${String(cause)}`);
    }
    if (!response.ok || !response.body)
      throw new TtsDownloadError("status", `Download of ${entry.file} failed: HTTP ${response.status}.`);
    let bytes = 0;
    const counted = Readable.fromWeb(response.body as never);
    counted.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      onBytes(Math.min(bytes, entry.size));
    });
    try {
      await pipeline(counted, NodeFs.createWriteStream(partial, { mode: 0o600 }), { signal });
    } catch (cause) {
      if (signal?.aborted) throw new TtsDownloadError("cancelled", "Download cancelled.");
      throw new TtsDownloadError("network", `Download of ${entry.file} broke: ${String(cause)}`);
    }
    if (bytes !== entry.size)
      throw new TtsDownloadError("size", `${entry.file} has ${bytes} bytes, expected ${entry.size}.`);
  }

  async remove(): Promise<void> {
    await NodeFsp.rm(this.directory, { recursive: true, force: true });
  }
}
