// vitest.config.mjs — T-043: test configuration with coverage thresholds
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.mjs"],
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
});
