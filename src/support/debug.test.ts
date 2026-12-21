import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

describe("support/debug — logDebug lee config viva", () => {
  let logDebug: typeof import("./debug").logDebug;
  let pluginConfig: typeof import("$lib/stores.svelte").pluginConfig;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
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

// S16: `DEBUG()` era un snapshot muerto sin consumidores; `logDebug` lee la
// config viva del store. El módulo ya no debe exponer el snapshot.
describe("support/debug — sin export muerto DEBUG (S16)", () => {
  it("no expone DEBUG()", async () => {
    vi.resetModules();
    const mod = await import("./debug");
    expect("DEBUG" in mod).toBe(false);
  });
});
