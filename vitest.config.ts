import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text", "json", "json-summary"],
      // Not coverage/: that folder is the coverage action, and Vitest empties its reports folder.
      reportsDirectory: ".coverage",
    },
  },
});
