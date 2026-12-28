// Test config for the packages of the web workspace. It has the same rules as the root vite.config.ts.
// It is not named vite.config.ts: Vitest looks for "../vite.config.ts" from the parent folder first and finds the app config.
import "vite-plus/test/config";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    fileParallelism: false,
    setupFiles: [
      fileURLToPath(new URL("./shared/src/testing/longTempDir.ts", import.meta.url)),
      fileURLToPath(new URL("./shared/src/testing/providerEnv.ts", import.meta.url)),
    ],
  },
});
