// The part of the OrbitApi contract for backgrounds. `defineOrbitContract` calls it, so the mock and the live client both run it.
// It only reads the list.
import { describe, expect, it } from "vite-plus/test";

import type { OrbitApi } from "./orbitApi";

export function defineBackgroundsContract(label: string, makeApi: () => OrbitApi | Promise<OrbitApi>): void {
  describe(`OrbitApi contract (backgrounds): ${label}`, () => {
    it("lists picture files with a name, a size and a modified time", async () => {
      const items = await (await makeApi()).backgrounds.list();
      for (const item of items) {
        expect(typeof item.name).toBe("string");
        expect(item.name.length).toBeGreaterThan(0);
        expect(Number.isFinite(item.size)).toBe(true);
        expect(Number.isFinite(item.modifiedAt)).toBe(true);
      }
    });
  });
}
