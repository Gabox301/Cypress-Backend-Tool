import { svelte } from "@sveltejs/vite-plugin-svelte";
import { resolve } from "path";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
    alias: {
      $lib: resolve(import.meta.dirname, "src/lib"),
    },
  },
  test: {
    environment: "jsdom",
    pool: "vmThreads",
    globals: true,
    testTimeout: 15000,
    hookTimeout: 30000,
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,svelte}"],
      // S16: los tests y el setup no son código de producción a medir.
      exclude: ["src/lib/types/**", "src/lib/__mocks__/**", "**/*.test.ts", "src/test-setup.ts"],
      // Baselines medidas en la suite verde (571 tests): 90.2% stmts,
      // 80.18% branches, 97.36% funcs, 91.77% lines. Se exige margen explícito
      // para que una regresión de cobertura falle el run.
      thresholds: {
        statements: 85,
        branches: 75,
        functions: 90,
        lines: 85,
      },
    },
  },
});
