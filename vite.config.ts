import { defineConfig } from "vite-plus";

// `host/` and `mods/` are owned by the game-host and addon work and opt in to
// lint and format on their own; everything under the four workspace globs is
// checked, and so is the host agent, which is a workspace package.
const foreign = ["mods/**", "host/*", "!host/agent", ".agents/**"];

export default defineConfig({
  test: {
    include: [
      "packages/**/*.test.{ts,tsx}",
      "apps/**/*.test.{ts,tsx}",
      "services/**/*.test.{ts,tsx}",
      "tools/**/*.test.{ts,tsx}",
      "host/agent/**/*.test.{ts,tsx}",
    ],
    passWithNoTests: true,
  },
  lint: {
    ignorePatterns: [
      "**/dist/**",
      "**/routeTree.gen.ts",
      "**/worker-configuration.d.ts",
      ...foreign,
    ],
  },
  fmt: {
    semi: true,
    singleQuote: false,
    trailingComma: "all",
    ignorePatterns: [
      "**/dist/**",
      "**/routeTree.gen.ts",
      "**/worker-configuration.d.ts",
      "**/tests/fixtures/**",
      "pnpm-lock.yaml",
      "PRODUCT.md",
      "AGENTS.md",
      "ENGINE_RESEARCH.md",
      ...foreign,
    ],
  },
});
