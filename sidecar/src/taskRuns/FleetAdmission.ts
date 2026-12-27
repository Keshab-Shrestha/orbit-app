import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import { endpoint, post, readPrivateFile } from "../background/privateEndpoint.ts";
import { ServerConfig } from "../config.ts";

export type FleetStatus = "ready" | "enrolling" | "offline" | "paused";
export type Claim = { id: string; binding: string };
export type Coordinator = { name: string; used: number; age: number | null };
type Reply = {
  coordinators?: Coordinator[];
  status: FleetStatus | "full" | "conflict" | "granted";
  total: number;
};

// A serial is committed before network I/O. A timed-out write can never
// supersede a later report from this same profile, even after process restart.
export const makeFleet = Effect.gen(function* () {
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const sql = yield* SqlClient.SqlClient;
  const [membership] = yield* sql<{ fleet: string }>`SELECT fleet FROM fleet_membership`.pipe(
    Effect.orDie,
  );
  const enrollment = yield* Effect.try({
    try: () => {
      const file = config && readPrivateFile(config.stateDir, "fleet.json");
      if (file === undefined && !membership) return undefined;
      const service = endpoint(file);
      const fleet = (file as { fleet: string }).fleet;
      if (
        typeof fleet !== "string" ||
        !/^[a-f0-9-]{36}$/.test(fleet) ||
        (membership && membership.fleet !== fleet)
      )
        throw Error("Wrong fleet");
      return { service, fleet };
    },
    catch: () => "invalid" as const,
  }).pipe(Effect.orElseSucceed(() => null));
  if (enrollment === undefined) return undefined;
  if (enrollment === null) {
    yield* Effect.logWarning("Fleet enrollment unavailable. New assignments held.");
    return {
      sync: (_used: number, _claim?: Claim) =>
        Effect.succeed<Reply>({ status: "offline", total: 0 }),
    };
  }
  const { service, fleet } = enrollment;
  const profile = yield* randomUuidV4;
  yield* sql`INSERT OR IGNORE INTO fleet_membership(singleton,fleet,profile)
    VALUES (1,${fleet},${profile})`.pipe(Effect.orDie);
  const sync = Effect.fn("Fleet.sync")(
    function* (used: number, claim?: Claim) {
      const [row] = yield* sql<{
        profile: string;
        serial: number;
      }>`UPDATE fleet_membership SET serial=serial+1
      WHERE singleton=1 RETURNING profile,serial`;
      if (!row) return { status: "offline", total: 0 } as const;
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const result = (await post(service, { fleet, ...row, used, claim }, signal)) as Reply & {
            fleet: string;
            serial: number;
          };
          if (
            result.fleet !== fleet ||
            result.serial !== row.serial ||
            !Number.isSafeInteger(result.total) ||
            result.total < 0 ||
            !["ready", "enrolling", "granted", "full", "conflict"].includes(result.status) ||
            (result.status === "granted" && (result.total > 4 || result.total < used + 1))
          )
            throw Error("Invalid admission");
          const peers = result.coordinators;
          if (
            !Array.isArray(peers) ||
            !peers.length ||
            peers.length > 64 ||
            peers.some(
              (peer) =>
                typeof peer.name !== "string" ||
                !/^[a-zA-Z0-9_-]{1,64}$/.test(peer.name) ||
                !Number.isSafeInteger(peer.used) ||
                peer.used < 0 ||
                (peer.age !== null && (!Number.isSafeInteger(peer.age) || peer.age < 0)),
            ) ||
            peers.reduce((sum, peer) => sum + peer.used, 0) !== result.total
          )
            throw Error("Invalid coordinator list");
          return result;
        },
        catch: () => "offline" as const,
      });
    },
    Effect.orElseSucceed((): Reply => ({ status: "offline", total: 0 })),
  );
  return { sync };
});
