// @effect-diagnostics nodeBuiltinImport:off -- A synchronous PATH lookup picks the binary Orbit gives the CLI.
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

import {
  ProviderSetupError,
  type ProviderAuthMethod,
  type ProviderInstanceId,
  type ServerProvider,
} from "@orbit/contracts";
import * as PtyAdapter from "@orbit/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import type { ProviderAuthController } from "./auth.ts";
import * as ProviderAuthFlow from "./providerAuthFlow.ts";
import type { ServerProviderDraft } from "./snapshotProbe.ts";

/** Same cap as the `terminal` interaction schema: only the tail of the output is kept. */
export const TERMINAL_OUTPUT_LIMIT = 16_384;

export type PtyFailure = (operation: string, detail: string, cause?: unknown) => ProviderSetupError;

/**
 * Runs a command in a PTY and shows its output as a `terminal` interaction.
 * Input and resize come back through `respond`. The PTY is killed when the scope closes.
 * Output goes to the owner only: it is never logged and never put in an error.
 */
export const runPtyTerminal = Effect.fnUntraced(function* (input: {
  readonly pty: Option.Option<PtyAdapter.PtyAdapter["Service"]>;
  readonly spawn: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
  };
  readonly context: ProviderAuthFlow.ProviderAuthFlowContext;
  readonly failure: PtyFailure;
  readonly exitDetail?: string;
}) {
  const { context, failure } = input;
  if (Option.isNone(input.pty))
    return yield* failure("start", "Interactive provider login is unavailable on this environment.");
  const exited = yield* Deferred.make<number>();
  const output = yield* Queue.sliding<string>(64);
  const process = yield* input.pty.value
    .spawn({
      shell: input.spawn.command,
      args: [...input.spawn.args],
      cwd: input.spawn.cwd,
      cols: 80,
      rows: 24,
      env: input.spawn.env,
    })
    .pipe(
      Effect.mapError((cause) =>
        failure("start", "Could not open the provider sign-in terminal.", cause),
      ),
    );
  const detachData = process.onData((data) => {
    Queue.offerUnsafe(output, data.slice(-TERMINAL_OUTPUT_LIMIT));
  });
  const detachExit = process.onExit(({ exitCode }) => {
    Deferred.doneUnsafe(exited, Effect.succeed(exitCode));
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      detachData();
      detachExit();
      try {
        process.kill();
      } catch {}
    }),
  );
  let transcript = "";
  let outputOffset = 0;
  const update = () =>
    context.setInteraction(
      { type: "terminal", id: "terminal", output: transcript, outputOffset },
      (response) =>
        response.type === "terminal"
          ? Effect.try({
              try: () => {
                if (response.size) process.resize(response.size.cols, response.size.rows);
                if (response.data) process.write(response.data);
              },
              catch: () =>
                failure("respond", "The provider sign-in terminal is no longer available."),
            })
          : Effect.void,
    );
  yield* update();
  yield* Queue.take(output).pipe(
    Effect.flatMap((data) => {
      outputOffset += data.length;
      transcript = (transcript + data).slice(-TERMINAL_OUTPUT_LIMIT);
      return update();
    }),
    Effect.forever,
    Effect.forkScoped,
  );
  if ((yield* Deferred.await(exited)) !== 0)
    return yield* failure(
      "start",
      input.exitDetail ?? "The provider login command did not finish successfully.",
    );
});

// Orbit gives a login CLI only these variables. USER is there because Claude reads the Keychain by user name.
const LOGIN_ENVIRONMENT_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR"] as const;

export const makeCliLoginEnvironment = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const key of LOGIN_ENVIRONMENT_KEYS) {
    const value = source[key];
    if (value) env[key] = value;
  }
  env.TERM = "xterm-256color";
  return env;
};

/** A bare command name is looked up in the PATH Orbit gives the CLI, not in the PTY's own lookup. */
export const resolveCliCommand = (command: string, searchPath: string | undefined): string => {
  if (command.includes("/") || !searchPath) return command;
  for (const directory of searchPath.split(NodePath.delimiter)) {
    if (!directory) continue;
    const candidate = NodePath.join(directory, command);
    try {
      NodeFs.accessSync(candidate, NodeFs.constants.X_OK);
      if (NodeFs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return command;
};

/**
 * Sign-in for an installed CLI: run its own login command in a terminal.
 * The CLI stores its own credential. Orbit never reads, stores or logs it.
 */
export const makeCliLoginAuth = Effect.fn("makeCliLoginAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly credentialKey: string;
  readonly method: { readonly id: string; readonly name: string };
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  /** Source for the few variables the CLI gets (see makeCliLoginEnvironment). */
  readonly environment: NodeJS.ProcessEnv;
  /** Runs after exit code 0, for example a provider status refresh. */
  readonly onSucceeded: Effect.Effect<unknown>;
}) {
  const pty = yield* Effect.serviceOption(PtyAdapter.PtyAdapter);
  const failure: PtyFailure = (operation, detail, cause) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail, cause });
  const method: ProviderAuthMethod = {
    id: options.method.id,
    name: options.method.name,
    description: null,
    type: "terminal",
  };
  const authenticate = Effect.fn("makeCliLoginAuth.authenticate")(function* (
    _methodId: string,
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    yield* Effect.gen(function* () {
      const env = makeCliLoginEnvironment(options.environment);
      yield* runPtyTerminal({
        pty,
        spawn: {
          command: resolveCliCommand(options.command, env.PATH),
          args: options.args,
          cwd: options.cwd,
          env,
        },
        context,
        failure,
        exitDetail: `${options.method.name} did not finish. Start sign-in again.`,
      });
      yield* context.verifying;
      yield* options.onSucceeded;
    }).pipe(Effect.scoped);
  });
  const controller: ProviderAuthController = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: options.credentialKey },
    methods: Effect.succeed([method]),
    defaultMethodId: method.id,
    authenticate,
    logout: Effect.fail(
      failure("logout", "Sign out with the provider's own command. Orbit does not hold this sign-in."),
    ),
  });
  return controller;
});

/** Marks snapshots so the UI shows Sign in. Orbit holds no sign-in of its own, so it offers no Sign out. */
export const withCliLoginSetup =
  (stamp: (draft: ServerProviderDraft) => ServerProvider) =>
  (draft: ServerProviderDraft): ServerProvider => {
    const provider = stamp(draft);
    return {
      ...provider,
      setup: { ...provider.setup, canInstall: provider.setup?.canInstall ?? false, canAuthenticate: true },
      auth: { ...provider.auth, canLogout: false },
    };
  };
