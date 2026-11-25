import { describe, expect, it, vi } from "vite-plus/test";

const { setupDatabaseTasksMock } = vi.hoisted(() => ({
  setupDatabaseTasksMock: vi.fn(),
}));

vi.mock("cypress", () => ({
  defineConfig: (config: unknown) => config,
}));

// Stub native .env loader so importing cypress.config.ts never reads a real `.env`.
vi.spyOn(process, "loadEnvFile").mockImplementation(() => {});

vi.mock("../src/node/tasks", () => ({
  setupDatabaseTasks: setupDatabaseTasksMock,
}));

describe("cypress.config setupNodeEvents", () => {
  /**
   * El mock replica el CONTRATO real de setupDatabaseTasks (rellenar sólo las
   * claves de snapshot ausentes en `expose` y devolver un objeto nuevo). Antes
   * devolvía su propio input, así que `expect(result).toBe(config)` no podía
   * fallar: una tautología.
   */
  const SNAPSHOT = {
    dbTaskPrefix: "",
    dbHost: "db.example.test",
    dbPort: "5433",
    dbDatabase: "shop",
  } as const;

  function mockMergedSetup() {
    setupDatabaseTasksMock.mockImplementation(
      (_on: unknown, config: { expose?: Record<string, unknown> }) => {
        const expose: Record<string, unknown> = { ...config.expose };
        for (const [key, value] of Object.entries(SNAPSHOT)) {
          if (!(key in expose) || expose[key] === undefined) expose[key] = value;
        }
        return { ...config, expose };
      },
    );
  }

  async function configModule() {
    return (await import("../cypress.config")).default as unknown as {
      e2e: {
        setupNodeEvents: (on: unknown, config: { expose: Record<string, unknown> }) => unknown;
      };
    };
  }

  it("devuelve el config MERGEADO por setupDatabaseTasks (snapshot de expose incluido)", async () => {
    mockMergedSetup();
    const setupNodeEvents = (await configModule()).e2e.setupNodeEvents;
    const on = vi.fn();
    const existingExpose = { snapshotOnly: false, existingValue: "preserved" };
    const config = { expose: existingExpose };

    const result = setupNodeEvents(on, config) as { expose: Record<string, unknown> };

    expect(setupDatabaseTasksMock).toHaveBeenCalledWith(on, config);
    expect(result.expose).toEqual({
      snapshotOnly: false,
      existingValue: "preserved",
      ...SNAPSHOT,
    });
  });

  it("propaga el objeto que devuelve setupDatabaseTasks, no el config de entrada", async () => {
    const merged = { expose: { dbHost: "sentinel.example.test" }, e2e: { marker: true } };
    setupDatabaseTasksMock.mockReturnValue(merged);
    const setupNodeEvents = (await configModule()).e2e.setupNodeEvents;
    const config = { expose: { snapshotOnly: false } };

    const result = setupNodeEvents(vi.fn(), config);

    // Selectivo: falla si setupNodeEvents ignora el retorno del setup.
    expect(result).toBe(merged);
    expect(result).not.toBe(config);
  });
});
