import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

// `debug.ts` ya no evalúa `Cypress.expose` al importar (el flag es perezoso):
// el stub se instala antes del import dinámico para fijar el entorno base.
describe("support/debug — logDebug lee config viva", () => {
  let logDebug: typeof import("./debug").logDebug;
  let pluginConfig: typeof import("$lib/stores.svelte").pluginConfig;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    vi.stubGlobal("Cypress", { expose: vi.fn().mockReturnValue(undefined) });
    logDebug = (await import("./debug")).logDebug;
    pluginConfig = (await import("$lib/stores.svelte")).pluginConfig;
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("silencioso por defecto", () => {
    pluginConfig.CYPRESS_PLUGIN_DEBUG = false;
    logDebug("nada");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("emite cuando se habilita en runtime sin reimportar", () => {
    pluginConfig.CYPRESS_PLUGIN_DEBUG = true;
    try {
      logDebug("hola");
      expect(warnSpy).toHaveBeenCalledWith("[cypress-backend-tool]", "hola");
    } finally {
      pluginConfig.CYPRESS_PLUGIN_DEBUG = false;
    }
  });
});

// Regresión: `Cypress.expose()` corría en el cuerpo del módulo. En unit tests
// (sin Cypress) o con un `expose` que lanza, importar `debug.ts` — que está en
// el grafo de comandos — rompía el plugin antes de registrar nada.
describe("support/debug — DEBUG perezoso y tolerante", () => {
  it("no llama a Cypress.expose al importar; lo hace al consultar DEBUG()", async () => {
    vi.resetModules();
    const expose = vi.fn().mockReturnValue(true);
    vi.stubGlobal("Cypress", { expose });
    try {
      const { DEBUG } = await import("./debug");
      expect(expose).not.toHaveBeenCalled();

      expect(DEBUG()).toBe(true);
      expect(expose).toHaveBeenCalledWith("CYPRESS_PLUGIN_DEBUG");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("DEBUG() devuelve false si Cypress no existe", async () => {
    vi.resetModules();
    vi.stubGlobal("Cypress", undefined);
    try {
      const { DEBUG } = await import("./debug");
      expect(DEBUG()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("DEBUG() devuelve false si Cypress.expose lanza o no es una función", async () => {
    vi.resetModules();
    vi.stubGlobal("Cypress", {
      expose: () => {
        throw new Error("expose hostil");
      },
    });
    try {
      const { DEBUG } = await import("./debug");
      expect(() => DEBUG()).not.toThrow();
      expect(DEBUG()).toBe(false);

      vi.resetModules();
      vi.stubGlobal("Cypress", {});
      const { DEBUG: DEBUG2 } = await import("./debug");
      expect(DEBUG2()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
