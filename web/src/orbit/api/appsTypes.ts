// Apps (ADR-076): small pages that an agent writes. The window runs one in a locked box. The shapes match core/API.md.
import type { Id } from "./types";

/** ADR-177. What an artifact holds. `html` runs in the locked box. `markdown` and `svg` are shown, never run. Set at creation. */
export type AppKind = "html" | "markdown" | "svg";

export interface OrbitApp {
  readonly id: Id;
  readonly name: string;
  readonly description: string;
  readonly kind: AppKind;
  /** The page may ask Orbit a question through `orbit.ask`. */
  readonly canAsk: boolean;
  readonly version: number;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface OrbitAppPage extends OrbitApp {
  readonly html: string;
}

export type AppVersionSource = "agent" | "restore" | "owner";

/** One stored version of an artifact (ADR-151). The service keeps the last 20. */
export interface AppVersion {
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly kind: AppKind;
  readonly canAsk: boolean;
  /** Epoch milliseconds. */
  readonly savedAt: number;
  readonly source: AppVersionSource;
  /** True for the version that is the artifact now. Only in the list. */
  readonly current?: boolean;
}

export interface AppVersionPage extends AppVersion {
  readonly html: string;
}

export type AppProposalAction = "create" | "update" | "remove";

/** What an agent proposes. Nothing changes until the owner approves. */
export interface AppProposal {
  readonly id: Id;
  readonly action: AppProposalAction;
  /** The app that an update or a remove names. Null for a create. */
  readonly appId: Id | null;
  /** The name of that app now. */
  readonly appName: string | null;
  readonly name: string | null;
  readonly description: string | null;
  readonly canAsk: boolean | null;
  readonly createdAt: number;
}

export interface AppProposalPage extends AppProposal {
  /** Null for a remove. */
  readonly html: string | null;
}

export interface AppsApi {
  /** Newest change first. No page text. */
  list(): Promise<ReadonlyArray<OrbitApp>>;
  /** The app with its page. */
  page(id: Id): Promise<OrbitAppPage>;
  /** Stored versions, newest first. No page text. */
  versions(id: Id): Promise<ReadonlyArray<AppVersion>>;
  /** One stored version with its page. Fails with 404 when the version is gone. */
  version(id: Id, n: number): Promise<AppVersionPage>;
  /** Makes version n the current artifact as a new version. Fails with 404 when the version is gone. */
  restore(id: Id, n: number): Promise<OrbitApp>;
  /** A real delete: the app and its notes go. */
  remove(id: Id): Promise<void>;
  /** The notes of one app. The page of an app reaches them only through the host bridge, never by an id it names. */
  readonly notes: {
    get(id: Id, key: string): Promise<string | null>;
    set(id: Id, key: string, value: string): Promise<void>;
    remove(id: Id, key: string): Promise<void>;
    keys(id: Id): Promise<ReadonlyArray<string>>;
  };
  /** The owner's side of an agent proposal. No call makes one: only an agent does, through the helper socket. */
  readonly proposals: {
    list(): Promise<ReadonlyArray<AppProposal>>;
    get(id: Id): Promise<AppProposalPage>;
    /** Makes the change now. Resolves with the app, or null after a remove. */
    approve(id: Id): Promise<OrbitApp | null>;
    reject(id: Id): Promise<void>;
  };
}
