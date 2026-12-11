import { defineConfig } from "vite-plus";

// `host/` and `mods/` are owned by the game-host and addon work and opt in to
// lint and format on their own; everything under the four workspace globs is
// checked, and so is the host agent, which is a workspace package.
const foreign = ["mods/**", "host/*", "!host/agent", ".agents/**"];

export default defineConfig({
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
      "**/eval/fixtures/**",
      "pnpm-lock.yaml",
      "PRODUCT.md",
      "AGENTS.md",
      "ENGINE_RESEARCH.md",
      ...foreign,
    ],
  },
});
