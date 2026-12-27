// Shared base config for the JS workspace. The upstream root config carried test caching for its
// own monorepo; Orbit needs none of it.
import "vite-plus/test/config";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    // Disk-heavy integration fixtures should not compete with every test file at once.
    fileParallelism: false,
    setupFiles: [
      fileURLToPath(new URL("./packages/shared/src/testing/longTempDir.ts", import.meta.url)),
      fileURLToPath(new URL("./packages/shared/src/testing/providerEnv.ts", import.meta.url)),
    ],
  },
});
