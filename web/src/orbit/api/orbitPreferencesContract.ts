// The part of the OrbitApi contract for preferences. `defineOrbitContract` calls it, so the mock and the live client both run it.
// It owns only keys that start `orbit:contract-test:` and removes them after each test, so it never reads or changes a real preference.
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { OrbitApi } from "./orbitApi";

const A = "orbit:contract-test:a";
const B = "orbit:contract-test:b";

export function definePreferencesContract(label: string, makeApi: () => OrbitApi | Promise<OrbitApi>): void {
  describe(`OrbitApi contract (preferences): ${label}`, () => {
    let api: OrbitApi | null = null;
    afterEach(async () => {
      await api?.preferences.put({ [A]: null, [B]: null }).catch(() => undefined);
      api = null;
    });
    const make = async () => (api = await makeApi());

    it("stores a value and reads it back with a higher revision", async () => {
      const prefs = (await make()).preferences;
      const before = await prefs.get();
      const { revision } = await prefs.put({ [A]: "one" });
      expect(revision).toBeGreaterThan(before.revision);
      const after = await prefs.get();
      expect(after.values[A]).toBe("one");
      expect(after.revision).toBe(revision);
    });

    it("merges: a put leaves the other keys alone", async () => {
      const prefs = (await make()).preferences;
      await prefs.put({ [A]: "one" });
      await prefs.put({ [B]: "two" });
      expect((await prefs.get()).values).toMatchObject({ [A]: "one", [B]: "two" });
    });

    it("removes a key with null", async () => {
      const prefs = (await make()).preferences;
      await prefs.put({ [A]: "one", [B]: "two" });
      await prefs.put({ [A]: null });
      const { values } = await prefs.get();
      expect(values[A]).toBeUndefined();
      expect(values[B]).toBe("two");
    });

    it("refuses a key that is not `orbit:` plus letters, digits and : _ . -", async () => {
      const prefs = (await make()).preferences;
      await expect(prefs.put({ "theme": "x" })).rejects.toMatchObject({ status: 400 });
      await expect(prefs.put({ "orbit:bad key": "x" })).rejects.toMatchObject({ status: 400 });
    });

    it("refuses a value over 65536 characters", async () => {
      const prefs = (await make()).preferences;
      await expect(prefs.put({ [A]: "x".repeat(65_537) })).rejects.toMatchObject({ status: 400 });
    });
  });
}
