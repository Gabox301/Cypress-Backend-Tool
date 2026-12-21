/**
 * Pruebas para src/index.ts — reutilización de contenedor, conexión de stores,
 * MutationObserver.
 *
 * Los globales de Cypress se simulan vía vi.stubGlobal ANTES de importar el módulo.
 * El módulo se auto-ejecuta al importarse (registra comandos), por lo que los
 * mocks deben existir primero.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { dbQueryFailure } from "$lib/utils/db-envelope";
import type { DbConnectionOptions } from "./support/plugin-types";
import type { ApiCall, DbQuery } from "$lib/types";
import { getTestStore, recordApiCall, recordDbQuery, resetTestStore } from "./support/test-store";

// ---------------------------------------------------------------------------
// Fábricas de mocks (hoisted — disponibles antes de la importación del módulo)
// ---------------------------------------------------------------------------
const { capturedCommands, cyStateMock, cypressExposeMock } = vi.hoisted(() => {
  const captured: Record<string, (...args: unknown[]) => unknown> = {};
  return {
    capturedCommands: captured,
    cyStateMock: vi.fn(),
    cypressExposeMock: vi.fn(),
  };
});

// Mock de pg solo para el test enlazado GUA (src/index.ts no importa pg —
// el mock solo lo consume la importación perezosa de ./node/tasks).
const { pgRefs } = vi.hoisted(() => {
  const mockPoolQuery = vi.fn();
  const mockClientQuery = vi.fn();
  const mockClientConnect = vi.fn();
  const mockClientEnd = vi.fn();
  const mockPoolOn = vi.fn();
  const mockPoolCtor = vi.fn(function MockPool(opts?: Record<string, unknown>) {
    return { query: mockPoolQuery, options: opts, on: mockPoolOn };
  });
  const mockClientCtor = vi.fn(function MockClient() {
    // `on` (W-A): el handler per-query ahora registra client.on("error", …);
    // sin este no-op el mock lanzaría TypeError si un test conduce la rama Client.
    return { query: mockClientQuery, connect: mockClientConnect, end: mockClientEnd, on: vi.fn() };
  });
  return {
    pgRefs: {
      mockPoolQuery,
      mockClientQuery,
      mockClientConnect,
      mockClientEnd,
      mockPoolOn,
      mockPoolCtor,
      mockClientCtor,
    },
  };
});

vi.mock("pg", () => ({
  default: { Pool: pgRefs.mockPoolCtor, Client: pgRefs.mockClientCtor },
  Pool: pgRefs.mockPoolCtor,
  Client: pgRefs.mockClientCtor,
}));

// ---------------------------------------------------------------------------
// Stub de los globales de Cypress ANTES de cualquier import de src/index.ts
// ---------------------------------------------------------------------------
vi.stubGlobal("cy", {
  state: cyStateMock,
});

vi.stubGlobal("Cypress", {
  expose: cypressExposeMock,
  Commands: {
    add: vi.fn((name: string, handler: (...args: unknown[]) => unknown) => {
      capturedCommands[name] = handler;
    }),
  },
  log: vi.fn(() => ({
    snapshot: vi.fn(function (this: unknown) {
      return this;
    }),
    set: vi.fn(function (this: unknown) {
      return this;
    }),
    end: vi.fn(),
  })),
  $: vi.fn(() => ({ length: 0 })),
});

/**
 * Doble FIEL de un Cypress Chainable (#5). `then(fn, options)` trata el segundo
 * argumento como `options` — nunca como reject handler — y un rechazo del
 * outcome no se entrega a ningún callback: la cadena falla. Un `Promise`
 * nativo (doble infiel, acepta `then(ok, onReject)`) ocultaba el bug.
 */
function chainable<T>(outcome: Promise<T>) {
  return {
    // eslint-disable-next-line unicorn/no-thenable -- doble deliberado: emula el Chainable de Cypress, que es thenable por definición
    then: (onFulfilled: (value: T) => unknown) => outcome.then(onFulfilled),
  } as unknown as Cypress.Chainable<T>;
}

// ---------------------------------------------------------------------------
// Limpia el documento entre tests
// ---------------------------------------------------------------------------
function cleanDocument() {
  document.body.innerHTML = "";
  const existing = document.getElementById("cypress-api-plugin-container");
  if (existing) existing.remove();
}

beforeEach(() => {
  cleanDocument();
  // cy.state() devuelve cosas distintas según la clave
  cyStateMock.mockImplementation((key: string) => {
    if (key === "window") return window;
    if (key === "document") return document;
    if (key === "runnable") return { id: "test-1" };
    return undefined;
  });
  // Config del plugin por defecto — snapshotOnly deshabilitado
  cypressExposeMock.mockImplementation((key: string) => {
    if (key === "CYPRESS_PLUGIN_DEBUG") return false;
    if (key === "snapshotOnly") return false;
    if (key === "dbTaskPrefix") return "";
    if (key === "dbHost") return "localhost";
    if (key === "dbPort") return "5432";
    if (key === "dbDatabase") return "test_db";
    if (key === "hideCredentialsOptions")
      return { headers: true, auth: true, body: true, query: true };
    return undefined;
  });
  // Polyfill de scrollIntoView para jsdom (usado por showApiUi/scrollToEntry)
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  // Mock de cy.request (necesario para los tests del handler http)
  const originalCy = globalThis.cy as unknown as Record<string, unknown>;
  originalCy.request = vi.fn().mockResolvedValue({
    status: 200,
    body: { ok: true },
    headers: { "content-type": "application/json" },
    statusText: "OK",
  });
  // cy.wait espiable para el backoff de retry: resuelve de inmediato y deja
  // asserts de delays por test (producción usa el cy.wait real de Cypress).
  originalCy.wait = vi.fn().mockResolvedValue(undefined);
  originalCy.window = vi.fn((_opts?: { log: boolean }) => Promise.resolve(window));
  originalCy.wrap = vi.fn(
    // eslint-disable-next-line unicorn/no-thenable -- mock deliberado: emula el objeto Chainable de Cypress, que por definición es thenable
    <T>(val: T) => ({ then: (cb: (v: T) => unknown) => cb(val) }) as Cypress.Chainable<T>,
  );
});

afterEach(() => {
  vi.clearAllMocks();
  cleanDocument();
});

// ===========================================================================
// Pruebas unitarias de reutilización de contenedor
// ===========================================================================
describe("createFreshContainer — reutilización de contenedor", () => {
  let createFreshContainer: (doc?: Document) => HTMLElement;

  beforeAll(async () => {
    const mod = await import("./index");
    createFreshContainer = (doc?: Document) => mod.createFreshContainer(doc || document);
  });

  it("crea el contenedor cuando no existe en el DOM", () => {
    const container = createFreshContainer(document);
    expect(container).toBeInstanceOf(HTMLElement);
    expect(container.id).toBe("cypress-api-plugin-container");
    expect(document.getElementById("cypress-api-plugin-container")).toBe(container);
  });

  it("reutiliza el mismo contenedor — el contenido se acumula, no se limpia", () => {
    const first = createFreshContainer(document);
    const second = createFreshContainer(document);
    expect(second).toBe(first); // Mismo elemento del DOM reutilizado
    expect(document.querySelectorAll("#cypress-api-plugin-container").length).toBe(1);
  });

  it("siempre tiene exactamente un contenedor tras cualquier número de llamadas", () => {
    let last: HTMLElement | null = null;
    for (let i = 0; i < 10; i++) {
      last = createFreshContainer(document);
    }
    const all = document.querySelectorAll("#cypress-api-plugin-container");
    expect(all.length).toBe(1);
    expect(all[0]).toBe(last);
  });
});

// ===========================================================================
// Pruebas de integración de conexión de stores
// ===========================================================================
describe("conexión de stores", () => {
  let addApiCall: (...args: any[]) => void;
  let addDbQuery: (...args: any[]) => void;
  let clearApiCalls: () => void;
  let clearDbQueries: () => void;
  let apiCalls: unknown[];
  let dbQueries: unknown[];

  beforeAll(async () => {
    const stores = await import("./lib/stores.svelte");
    addApiCall = stores.addApiCall;
    addDbQuery = stores.addDbQuery;
    clearApiCalls = stores.clearApiCalls;
    clearDbQueries = stores.clearDbQueries;
    // Accede a los arrays reactivos $state — vitest los desempaqueta vía proxy
    apiCalls = stores.apiCalls as unknown[];
    dbQueries = stores.dbQueries as unknown[];
  });

  beforeEach(() => {
    // Limpia los stores antes de cada test
    clearApiCalls();
    clearDbQueries();
  });

  function mockHttpHandler(url: string, method = "GET", status = 200) {
    const options = { url, method };
    // Simula lo que hace el handler real: llama a cy.request → .then()
    const cyResponse = {
      status,
      statusText: status === 200 ? "OK" : "Error",
      headers: { "content-type": "application/json" },
      body: { result: "ok" },
    };
    const response = {
      status: cyResponse.status,
      statusText: cyResponse.statusText,
      headers: cyResponse.headers as Record<string, string>,
      body: cyResponse.body,
      duration: 42,
      size: JSON.stringify(cyResponse.body).length,
      cookies: [],
    };
    const call = {
      id: crypto.randomUUID(),
      request: {
        url: options.url,
        method: options.method,
        headers: undefined,
        body: undefined,
        qs: undefined,
        auth: undefined,
      },
      response,
      timestamp: Date.now(),
    };
    addApiCall(call);
    return call;
  }

  it("tras una simulación de cy.http(), apiCalls contiene una entrada con datos correctos", () => {
    const call = mockHttpHandler("https://api.example.com/users", "GET");
    expect(apiCalls).toHaveLength(1);
    const stored = apiCalls[0] as Record<string, unknown>;
    expect(stored.id).toBe(call.id);
    expect((stored.request as Record<string, unknown>).url).toBe("https://api.example.com/users");
    expect((stored.request as Record<string, unknown>).method).toBe("GET");
    expect((stored.response as Record<string, unknown>).status).toBe(200);
  });

  it("tras una simulación de cy.query(), dbQueries contiene una entrada con datos correctos", () => {
    const queryCall = {
      id: crypto.randomUUID(),
      connectionId: "conn-default",
      query: "SELECT 1",
      result: [{ col: 1 }],
      duration: 5,
      timestamp: Date.now(),
    };
    addDbQuery(queryCall);
    expect(dbQueries).toHaveLength(1);
    const stored = dbQueries[0] as Record<string, unknown>;
    expect(stored.id).toBe(queryCall.id);
    expect(stored.query).toBe("SELECT 1");
    expect(stored.result as unknown[]).toHaveLength(1);
  });

  it("dos llamadas secuenciales cy.http() preservan el orden de inserción", () => {
    const call1 = mockHttpHandler("https://api.example.com/first", "GET");
    const call2 = mockHttpHandler("https://api.example.com/second", "POST");
    expect(apiCalls).toHaveLength(2);
    expect((apiCalls[0] as Record<string, unknown>).id).toBe(call1.id);
    expect((apiCalls[1] as Record<string, unknown>).id).toBe(call2.id);
    expect(((apiCalls[0] as Record<string, unknown>).request as Record<string, unknown>).url).toBe(
      "https://api.example.com/first",
    );
    expect(((apiCalls[1] as Record<string, unknown>).request as Record<string, unknown>).url).toBe(
      "https://api.example.com/second",
    );
  });

  it("la limpieza de beforeEach vacía ambos arreglos entre tests simulados", () => {
    // Simula la ejecución del test A
    mockHttpHandler("https://api.example.com/a", "GET");
    const queryCall = {
      id: crypto.randomUUID(),
      connectionId: "conn-1",
      query: "SELECT * FROM a",
      result: [],
      duration: 1,
      timestamp: Date.now(),
    };
    addDbQuery(queryCall);
    expect(apiCalls).toHaveLength(1);
    expect(dbQueries).toHaveLength(1);
    // Simula la limpieza de beforeEach (como ocurriría entre tests)
    clearApiCalls();
    clearDbQueries();
    expect(apiCalls).toHaveLength(0);
    expect(dbQueries).toHaveLength(0);
    // Simula la ejecución del test B — debería empezar desde cero
    const callB = mockHttpHandler("https://api.example.com/b", "POST");
    expect(apiCalls).toHaveLength(1);
    expect((apiCalls[0] as Record<string, unknown>).id).toBe(callB.id);
  });
});

// ===========================================================================
// Resiliencia de reintentos del MutationObserver
// ===========================================================================
describe("resiliencia de MutationObserver", () => {
  let createFreshContainer: (doc?: Document) => HTMLElement;

  beforeAll(async () => {
    const mod = await import("./index");
    createFreshContainer = (doc?: Document) => mod.createFreshContainer(doc || document);
  });

  it("al eliminar el contenedor del DOM — la siguiente llamada crea uno nuevo", () => {
    const container = createFreshContainer(document);
    expect(container.isConnected).toBe(true);
    // Simula la reproducción de snapshot de Cypress eliminándolo
    container.remove();
    expect(container.isConnected).toBe(false);
    // La siguiente llamada debe crear un contenedor nuevo (siempre lo hace)
    const fresh = createFreshContainer(document);
    expect(fresh.isConnected).toBe(true);
    expect(fresh).not.toBe(container);
    expect(document.querySelectorAll("#cypress-api-plugin-container").length).toBe(1);
  });

  it("tras eliminar el contenedor, el siguiente montaje crea un elemento nuevo", () => {
    const container1 = createFreshContainer(document);
    expect(document.body.contains(container1)).toBe(true);
    // Lo elimina (reproducción de snapshot)
    container1.remove();
    // Siempre crea un contenedor nuevo
    const container2 = createFreshContainer(document);
    expect(document.body.contains(container2)).toBe(true);
    expect(container2).not.toBe(container1);
    expect(document.body.contains(container1)).toBe(false); // el anterior ya no está
  });

  it("cada llamada produce exactamente un contenedor en el DOM", () => {
    createFreshContainer(document);
    createFreshContainer(document);
    createFreshContainer(document);
    const last = createFreshContainer(document);
    // Solo debería existir un contenedor
    const all = document.querySelectorAll("#cypress-api-plugin-container");
    expect(all.length).toBe(1);
    expect(all[0]).toBe(last);
  });
});

// ===========================================================================
// Corrección del bug de cuerpo de respuesta vacío
// ===========================================================================
describe("manejo de cuerpo de respuesta vacío", () => {
  beforeAll(async () => {
    // Asegura que el módulo esté cargado para que los comandos se capturen
    await import("./index");
  });

  it("retorna size: 0 cuando cy.request devuelve body: undefined (204 No Content)", async () => {
    // Arrange: mockea cy.request para devolver un 204 con body undefined
    const mockRequest = vi.fn().mockResolvedValue({
      status: 204,
      body: undefined,
      headers: {},
      statusText: "No Content",
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;
    // Act: llama al handler http real capturado durante la importación del módulo
    const httpHandler = capturedCommands["http"] as (
      ...args: unknown[]
    ) => Promise<Record<string, unknown>>;
    const result = await httpHandler({ url: "https://api.example.com/no-content", method: "GET" });
    // Assert: size debe ser 0 (no romper por JSON.stringify(undefined).length)
    expect(result).toBeDefined();
    expect(result.size).toBe(0);
  });

  it("sigue calculando el tamaño correctamente cuando el cuerpo está presente", async () => {
    // Arrange: mockea cy.request con una respuesta normal
    const mockRequest = vi.fn().mockResolvedValue({
      status: 200,
      body: { id: 1, name: "test" },
      headers: { "content-type": "application/json" },
      statusText: "OK",
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;
    // Act
    const httpHandler = capturedCommands["http"] as (
      ...args: unknown[]
    ) => Promise<Record<string, unknown>>;
    const result = await httpHandler({ url: "https://api.example.com/data", method: "GET" });
    // Assert: size debería ser JSON.stringify(body).length = 22
    expect(result).toBeDefined();
    expect(result.size).toBe(22);
  });
});

describe("query task prefix", () => {
  function exposeWithPrefix(prefix: string) {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key === "dbTaskPrefix") return prefix;
      if (key === "dbHost") return "localhost";
      if (key === "dbPort") return "5432";
      if (key === "dbDatabase") return "test_db";
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
  }

  it("calls exactly one task with the exposed prefix and no getConfig hop", async () => {
    exposeWithPrefix("myapp_");

    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName === "myapp_db:query") {
          return Promise.resolve({ rows: [{ value: 1 }], rowCount: 1 });
        }
        return Promise.reject(new Error(`Unexpected task: ${taskName}`));
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const queryHandler = capturedCommands["query"] as (query: string) => Promise<unknown>;
    await queryHandler("SELECT 1");

    expect(task).toHaveBeenCalledTimes(1);
    expect(task.mock.calls.map(([taskName]) => taskName)).toEqual(["myapp_db:query"]);
    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1" });
  });

  it("keeps default credentials out of query task arguments and redacts query logs by default", async () => {
    const query = "SELECT 'sql-secret' AS token";
    const rows = [{ token: "database-result-secret" }];
    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName === "db:getConfig") {
          return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
        }
        if (taskName === "db:query") {
          return Promise.resolve({ rows, rowCount: rows.length });
        }
        return Promise.reject(new Error(`Unexpected task: ${taskName}`));
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const queryHandler = capturedCommands["query"] as (
      query: string,
    ) => Promise<{ rows: unknown[] }>;
    const result = await queryHandler(query);
    const log = (globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> }).log;
    const logOptions = log.mock.calls[0]?.[0] as { message: string; consoleProps: () => unknown };

    expect(task.mock.calls[0]?.[1]).toEqual({ query });
    expect(task.mock.calls[0]?.[2]).toEqual({ log: false });
    expect(logOptions.message).not.toContain("sql-secret");
    expect(JSON.stringify(logOptions.consoleProps())).not.toContain("sql-secret");
    expect(JSON.stringify(logOptions.consoleProps())).not.toContain("database-result-secret");
    expect(result.rows).toEqual(rows);
  });

  it("preserves explicit per-query connection overrides", async () => {
    const connectionOptions = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    };
    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName === "db:getConfig") {
          return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
        }
        if (taskName === "db:query") {
          return Promise.resolve({ rows: [], rowCount: 0 });
        }
        return Promise.reject(new Error(`Unexpected task: ${taskName}`));
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const queryHandler = capturedCommands["query"] as (
      query: string,
      options: unknown,
    ) => Promise<unknown>;
    await queryHandler("SELECT 1", connectionOptions);

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1", ...connectionOptions });
    expect(task.mock.calls[0]?.[2]).toEqual({ log: false });
  });
});

describe("query rowCount history (QPH-04)", () => {
  it("stores the PostgreSQL affected rowCount in the DbQuery history entry", async () => {
    const stores = await import("./lib/stores.svelte");
    stores.clearDbQueries();
    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName === "db:getConfig") {
          return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
        }
        if (taskName === "db:query") {
          return Promise.resolve({ rows: [], rowCount: 3 });
        }
        return Promise.reject(new Error(`Unexpected task: ${taskName}`));
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const queryHandler = capturedCommands["query"] as (query: string) => Promise<unknown>;
    await queryHandler("DELETE FROM users WHERE active = false");

    expect(stores.dbQueries).toHaveLength(1);
    const entry = stores.dbQueries[0] as unknown as Record<string, unknown>;
    expect(entry.result).toEqual([]);
    expect(entry.rowCount).toBe(3);
  });
});

describe("query bind values (QBV-02)", () => {
  beforeAll(async () => {
    await import("./index");
  });

  function mockQueryTasks(rows: unknown[] = [{ value: 1 }]) {
    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName === "db:getConfig") {
          return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
        }
        if (taskName === "db:query") {
          return Promise.resolve({ rows, rowCount: rows.length });
        }
        return Promise.reject(new Error(`Unexpected task: ${taskName}`));
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  function lastLogOptions() {
    const cypress = globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> };
    const call = cypress.log.mock.calls[cypress.log.mock.calls.length - 1]?.[0] as {
      message: string;
      consoleProps: () => unknown;
    };
    return call;
  }

  it("forwards array values through the task args and keeps raw values in the response", async () => {
    const task = mockQueryTasks([{ id: 1 }]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
      values?: unknown,
      options?: unknown,
    ) => Promise<{ rows: unknown[]; values?: unknown[] }>;

    const result = await queryHandler("SELECT $1::int AS id", [1]);

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT $1::int AS id", values: [1] });
    expect(result.values).toEqual([1]);
  });

  it("redacts values in logs wherever query text is redacted but keeps raw values for assertions", async () => {
    const secret = "bind-value-secret";
    const task = mockQueryTasks([{ token: "row-secret" }]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
      values?: unknown,
    ) => Promise<{ rows: unknown[]; values?: unknown[] }>;

    const result = await queryHandler("SELECT $1 AS token", [secret]);

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT $1 AS token", values: [secret] });
    const logOptions = lastLogOptions();
    const logged = JSON.stringify(logOptions.consoleProps());
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain("row-secret");
    expect(result.values).toEqual([secret]);
  });

  it("leaves the 1-arg call unchanged with no values sent", async () => {
    const task = mockQueryTasks([{ value: 1 }]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
    ) => Promise<{ values?: unknown[] }>;

    const result = await queryHandler("SELECT 1");

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1" });
    expect(task.mock.calls[0]?.[1]).not.toHaveProperty("values");
    expect(result.values).toBeUndefined();
  });

  it("leaves the 2-arg-object call unchanged with no values sent", async () => {
    const connectionOptions = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    };
    const task = mockQueryTasks([]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
      options: unknown,
    ) => Promise<{ values?: unknown[] }>;

    const result = await queryHandler("SELECT 1", connectionOptions);

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1", ...connectionOptions });
    expect(task.mock.calls[0]?.[1]).not.toHaveProperty("values");
    expect(result.values).toBeUndefined();
  });

  it("honest partial: 2nd-arg with only host forwards just the override", async () => {
    const partial: DbConnectionOptions = { host: "override.example.test" };
    const task = mockQueryTasks([{ value: 1 }]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
      options: unknown,
    ) => Promise<{ values?: unknown[] }>;

    await queryHandler("SELECT 1", partial);

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1", host: "override.example.test" });
  });

  it("preserves explicit per-query overrides when values are supplied as the 2nd arg", async () => {
    const connectionOptions = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    };
    const task = mockQueryTasks([]);
    const queryHandler = capturedCommands["query"] as (
      query: string,
      values: unknown,
      options: unknown,
    ) => Promise<{ values?: unknown[] }>;

    const result = await queryHandler("SELECT $1::int", [42], connectionOptions);

    expect(task.mock.calls[0]?.[1]).toEqual({
      query: "SELECT $1::int",
      values: [42],
      ...connectionOptions,
    });
    expect(result.values).toEqual([42]);
  });
});

describe("HTTP failure entries (FCU-01)", () => {
  let apiCallsStore: unknown[];
  let clearStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    apiCallsStore = stores.apiCalls as unknown[];
    clearStore = stores.clearApiCalls;
  });

  beforeEach(() => {
    clearStore();
  });

  function httpHandler() {
    return capturedCommands["http"] as (options: unknown) => Promise<Record<string, unknown>>;
  }

  function cypressLogMock() {
    return (globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> }).log;
  }

  function lastLogOptions() {
    const calls = cypressLogMock().mock.calls;
    return calls[calls.length - 1]?.[0] as { message: string; consoleProps: () => unknown };
  }

  function windowHistory(): unknown[] {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { apiCalls: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.["test-1"]?.apiCalls ?? [];
  }

  it("H2: failOnStatusCode throw renders an entry with the full response and rethrows", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 500,
      statusText: "Internal Server Error",
      headers: { "content-type": "application/json" },
      body: { error: "boom" },
      cookies: [],
    });
    const historyBefore = windowHistory().length;

    let caught: unknown;
    try {
      await httpHandler()({ url: "https://api.example.com/fails", method: "GET" });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("500");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toMatchObject({ status: 500, body: { error: "boom" } });
    expect(entry.response.headers).toEqual({ "content-type": "application/json" });
    expect(entry.error).toContain("500");
    expect(windowHistory()).toHaveLength(historyBefore + 1);
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
  });

  it("H2: exhausts retries on 503 then throws with collected attempts/retryCount", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 503,
      statusText: "Service Unavailable",
      headers: {},
      body: "down",
      cookies: [],
    });
    await expect(
      httpHandler()({
        url: "https://api.example.com/flaky",
        method: "GET",
        retry: { retries: 2, delay: 0 },
      }),
    ).rejects.toThrow("503");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response.attempts).toHaveLength(3);
    expect(entry.response.retryCount).toBe(2);
    expect(entry.error).toContain("503");
  });

  // -------------------------------------------------------------------------
  // #1 — 3xx no es un fallo: cy.request sólo falla en 4xx/5xx, así que 3xx
  // resuelve, renderiza la entrada (el panel ya tiene la etiqueta REDIR) y
  // nunca entra al reintento (isRetryableStatus sólo cubre 408/429/5xx).
  // -------------------------------------------------------------------------
  it("#1: 304 se trata como éxito, renderiza la entrada y no reintenta", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      status: 304,
      statusText: "Not Modified",
      headers: { etag: '"abc"' },
      body: "",
      cookies: [],
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;

    const response = (await httpHandler()({
      url: "https://api.example.com/cached",
      method: "GET",
      retry: { retries: 2, delay: 0 },
    })) as unknown as { status: number };

    expect(response.status).toBe(304);
    // Un 3xx reintentable por status habría hecho 3 requests: sólo se hizo uno.
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response.status).toBe(304);
    expect(entry.error).toBeUndefined();
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
  });

  it("#1: 301 con failOnStatusCode por defecto resuelve en vez de lanzar", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 301,
      statusText: "Moved Permanently",
      headers: { location: "https://api.example.com/next" },
      body: "",
      cookies: [],
    });
    const historyBefore = windowHistory().length;

    const response = (await httpHandler()({
      url: "https://api.example.com/old",
      method: "GET",
    })) as unknown as { status: number };

    expect(response.status).toBe(301);
    expect(apiCallsStore).toHaveLength(1);
    expect(apiCallsStore[0] as Record<string, any>).toMatchObject({
      response: { status: 301 },
    });
    expect((apiCallsStore[0] as Record<string, any>).error).toBeUndefined();
    expect(windowHistory()).toHaveLength(historyBefore + 1);
  });

  // -------------------------------------------------------------------------
  // isIdempotentMethod(undefined): el transporte delega el método por defecto
  // (GET) a cy.request, así que la etiqueta del log debe decir lo mismo en vez
  // de imprimir `undefined`.
  // -------------------------------------------------------------------------
  it("método por defecto: el log de éxito etiqueta GET igual que el transporte", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      body: { ok: true },
      cookies: [],
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;

    await httpHandler()({ url: "https://api.example.com/default-method" });

    const logOptions = lastLogOptions() as unknown as { name?: string; message: string };
    expect(logOptions.name).toBe("GET");
    expect(logOptions.message).toBe("GET https://api.example.com/default-method");
    // El default sigue delegándose a cy.request: no se fuerza el método.
    const transportOptions = mockRequest.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(transportOptions.method).toBeUndefined();
  });

  it("método por defecto: el log de fallo también etiqueta GET", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(new Error("boom"));

    await expect(httpHandler()({ url: "https://api.example.com/boom" })).rejects.toThrow(
      "cy.http request failed",
    );

    const logOptions = lastLogOptions() as unknown as { name?: string; message: string };
    expect(logOptions.name).toBe("GET");
    expect(logOptions.message).toBe("GET https://api.example.com/boom");
  });

  it("H1: cy.request rejection renders a degraded entry with null response and rethrows a redacted error", async () => {
    const transportError = new Error("getaddrinfo ENOTFOUND example.test");
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(transportError);
    const historyBefore = windowHistory().length;

    let caught: unknown;
    try {
      await httpHandler()({ url: "https://example.test/unreachable", method: "GET" });
    } catch (e) {
      caught = e;
    }

    // S4: el rechazo crudo ya no se reenvía tal cual (message puede arrastrar
    // URL/credenciales); el Error lanzado es un identificador redactado.
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(transportError);
    expect((caught as Error).message).toContain("cy.http request failed");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.request).toMatchObject({ url: "https://example.test/unreachable", method: "GET" });
    expect(entry.response).toBeNull();
    expect(entry.error).toContain("ENOTFOUND");
    expect(windowHistory()).toHaveLength(historyBefore + 1);
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
  });

  it("H1: rejection carrying status/body preserves the available response", async () => {
    const rejection = {
      status: 502,
      statusText: "Bad Gateway",
      headers: { "content-type": "application/json" },
      body: { upstream: "down" },
      message: "Bad Gateway",
    };
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(rejection);

    let caught: unknown;
    try {
      await httpHandler()({ url: "https://example.test/gateway", method: "GET" });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(rejection);
    expect((caught as Error).message).toContain("status 502");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toMatchObject({ status: 502, body: { upstream: "down" } });
    expect(entry.error).toContain("Bad Gateway");
  });

  it("H1 with retry and carried status stores retryCount >= 0 instead of -1", async () => {
    const rejection = {
      status: 502,
      statusText: "Bad Gateway",
      headers: {},
      body: "down",
      message: "Bad Gateway",
    };
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(rejection);

    let caught: unknown;
    try {
      await httpHandler()({
        url: "https://example.test/gateway-retry",
        method: "GET",
        retry: { retries: 2, delay: 0 },
      });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(rejection);
    expect((caught as Error).message).toContain("status 502");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toMatchObject({ status: 502 });
    expect(entry.error).toContain("Bad Gateway");
    expect(entry.response.retryCount).toBeGreaterThanOrEqual(0);
  });

  it("redacts failure log projections by default while keeping raw data in the store", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 403,
      statusText: "Forbidden",
      headers: { "x-secret": "response-header-secret" },
      body: { accessToken: "response-body-secret" },
      cookies: [],
    });

    await expect(
      httpHandler()({
        url: "https://api.example.com/secure",
        method: "POST",
        body: { password: "request-body-secret" },
      }),
    ).rejects.toThrow("403");

    const logOutput = JSON.stringify(lastLogOptions().consoleProps());
    expect(logOutput).not.toContain("request-body-secret");
    expect(logOutput).not.toContain("response-body-secret");
    expect(logOutput).not.toContain("response-header-secret");
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response.body).toEqual({ accessToken: "response-body-secret" });
    expect((entry.request as Record<string, unknown>).body).toEqual({
      password: "request-body-secret",
    });
  });

  it("leaves success entries without an error", async () => {
    const result = await httpHandler()({ url: "https://api.example.com/ok", method: "GET" });

    expect(result.status).toBe(200);
    expect(apiCallsStore).toHaveLength(1);
    expect((apiCallsStore[0] as Record<string, unknown>).error).toBeUndefined();
  });
});

describe("HTTP log redaction", () => {
  it("redacts request and response log output by default without changing returned data", async () => {
    const secrets = [
      "url-password",
      "url-secret",
      "fragment-secret",
      "header-secret",
      "request-body-secret",
      "query-secret",
      "basic-password",
      "response-header-secret",
      "response-body-secret",
      "cookie-secret",
    ];
    const response = {
      status: 200,
      statusText: "OK",
      headers: { "X-Response-Key": "response-header-secret" },
      body: { accessToken: "response-body-secret" },
      cookies: [{ name: "session", value: "cookie-secret", domain: "example.test", path: "/" }],
    };
    const request = {
      url: "https://url-user:url-password@example.test/users?token=url-secret#access_token=fragment-secret",
      method: "POST",
      headers: { Authorization: "Bearer header-secret" },
      body: { password: "request-body-secret" },
      qs: { apiKey: "query-secret" },
      auth: { username: "basic-user", password: "basic-password" },
    };
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockResolvedValue(response);

    const httpHandler = capturedCommands["http"] as (
      options: unknown,
    ) => Promise<Record<string, unknown>>;
    const result = await httpHandler(request);
    const log = (globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> }).log;
    const logOptions = log.mock.calls[0]?.[0] as { message: string; consoleProps: () => unknown };
    const logOutput = `${logOptions.message} ${JSON.stringify(logOptions.consoleProps())}`;

    for (const secret of secrets) {
      expect(logOutput).not.toContain(secret);
    }
    expect(result.body).toEqual(response.body);
  });
});

describe("DB failure entries (FCU-02)", () => {
  let dbQueriesStore: unknown[];
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearDbStore();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<unknown>;
  }

  function cypressLogMock() {
    return (globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> }).log;
  }

  function windowDbHistory(): unknown[] {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { dbQueries: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.["test-1"]?.dbQueries ?? [];
  }

  function mockDbTasks(options: { queryResult?: unknown; queryError?: unknown }) {
    const task = vi.fn(
      (taskName: string, _args?: Record<string, unknown>, _options?: { log?: boolean }) => {
        if (taskName !== "db:query") throw new Error(`Unexpected task: ${taskName}`);
        // #5: el task resuelve el envelope de fallo (nunca rechaza) y el
        // Chainable se modela fielmente: `then` de un solo callback.
        return chainable(
          Promise.resolve(
            options.queryError === undefined
              ? (options.queryResult ?? { rows: [{ value: 1 }], rowCount: 1 })
              : dbQueryFailure(options.queryError),
          ),
        );
      },
    );
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  function mockExposeWithoutSnapshot() {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
  }

  it("D2: db:query rejection renders an entry with connectionId + error and rethrows a wrapped Error", async () => {
    const dbError = Object.assign(new Error('relation "missing_table" does not exist'), {
      code: "42P01",
    });
    mockDbTasks({ queryError: dbError });
    const historyBefore = windowDbHistory().length;

    let caught: unknown;
    try {
      await queryHandler()("SELECT * FROM missing_table");
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    // S3 (1.5.0): el rechazo ya no se reenvía tal cual — pg adjunta detalle de
    // fila en el message (unique violations), así que el Error lleva sólo código
    // e identificador de conexión. El detalle queda en la entrada del panel.
    expect(caught).not.toBe(dbError);
    expect((caught as Error).message).toBe(
      "cy.query failed: db:query rejected (postgres 42P01) — connectionId localhost:5432/test_db",
    );
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("localhost:5432/test_db");
    expect(entry.query).toBe("SELECT * FROM missing_table");
    expect(entry.result).toBeNull();
    expect(entry.rowCount).toBe(0);
    expect(entry.error).toContain("missing_table");
    expect(entry.database).toBe("test_db");
    expect(typeof entry.duration).toBe("number");
    expect(windowDbHistory()).toHaveLength(historyBefore + 1);
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
  });

  it("D2: keeps explicit connection overrides in the failure connectionId", async () => {
    const dbError = new Error("connection refused");
    const connectionOptions = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    };
    const task = mockDbTasks({ queryError: dbError });

    let caught: unknown;
    try {
      await queryHandler()("SELECT $1::int", [42], connectionOptions);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(dbError);
    expect((caught as Error).message).toBe(
      "cy.query failed: db:query rejected (unknown cause) — connectionId " +
        "override.example.test:5544/override_db",
    );
    expect(task.mock.calls[0]?.[1]).toEqual({
      query: "SELECT $1::int",
      values: [42],
      ...connectionOptions,
    });
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("override.example.test:5544/override_db");
    expect(entry.database).toBe("override_db");
    expect(entry.error).toContain("connection refused");
  });

  it("sync-degraded: absent snapshot + no overrides renders an unknown entry and throws without calling any task", async () => {
    mockExposeWithoutSnapshot();
    const task = mockDbTasks({});
    const historyBefore = windowDbHistory().length;

    let caught: unknown;
    try {
      await queryHandler()("SELECT 1");
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("cy.query failed");
    expect((caught as Error).message).toContain("unknown");
    expect(task).not.toHaveBeenCalled();
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("unknown");
    expect(entry.query).toBe("SELECT 1");
    expect(entry.result).toBeNull();
    expect(entry.rowCount).toBe(0);
    expect(entry.database).toBe("unknown");
    expect(windowDbHistory()).toHaveLength(historyBefore + 1);
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
  });

  it("sync-degraded: per-query overrides proceed without a snapshot", async () => {
    mockExposeWithoutSnapshot();
    const task = mockDbTasks({});
    const connectionOptions = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    };

    await queryHandler()("SELECT 1", connectionOptions);

    expect(task).toHaveBeenCalledTimes(1);
    expect(task.mock.calls[0]?.[0]).toBe("db:query");
    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1", ...connectionOptions });
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("override.example.test:5544/override_db");
    expect(entry.database).toBe("override_db");
  });

  it("sync-degraded: partial overrides without a snapshot fall back per segment without undefined segments", async () => {
    mockExposeWithoutSnapshot();
    const task = mockDbTasks({});

    await queryHandler()("SELECT 1", { database: "partial_db" });

    expect(task).toHaveBeenCalledTimes(1);
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("localhost:5432/partial_db");
    expect(entry.connectionId).not.toContain("undefined");
    expect(entry.database).toBe("partial_db");
  });

  it("redacts failure log projections by default while keeping raw data in the store", async () => {
    const dbError = new Error("column 'query-secret' does not exist");
    mockDbTasks({ queryError: dbError });

    await expect(queryHandler()("SELECT 'query-secret'", ["bind-secret"])).rejects.toThrow(
      "db:query rejected",
    );

    const log = cypressLogMock();
    const logOptions = log.mock.calls[log.mock.calls.length - 1]?.[0] as {
      message: string;
      consoleProps: () => unknown;
    };
    const logOutput = `${logOptions.message} ${JSON.stringify(logOptions.consoleProps())}`;
    expect(logOutput).not.toContain("query-secret");
    expect(logOutput).not.toContain("bind-secret");
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.query).toContain("query-secret");
    expect(entry.error).toContain("query-secret");
  });

  it("leaves success entries without an error", async () => {
    mockDbTasks({});

    await queryHandler()("SELECT 1");

    expect(dbQueriesStore).toHaveLength(1);
    expect((dbQueriesStore[0] as Record<string, unknown>).error).toBeUndefined();
  });
});

describe("DB invalid result guard (QIR-1..QIR-3)", () => {
  let dbQueriesStore: unknown[];
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearDbStore();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<unknown>;
  }

  function cypressLogMock() {
    return (globalThis.Cypress as unknown as { log: ReturnType<typeof vi.fn> }).log;
  }

  function mockQueryResolving(resolvedValue: unknown) {
    const task = vi.fn((taskName: string) => {
      if (taskName === "db:getConfig") {
        return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
      }
      if (taskName === "db:query") {
        return Promise.resolve(resolvedValue);
      }
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  async function catchQuery(...args: unknown[]) {
    let caught: unknown;
    try {
      await queryHandler()(...args);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  function expectInvalidResultEntry(queryText: string) {
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("localhost:5432/test_db");
    expect(entry.query).toBe(queryText);
    expect(entry.result).toBeNull();
    expect(entry.error).toContain("invalid db:query result");
    expect(entry.database).toBe("test_db");
    expect(cypressLogMock()).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[id^="cabt-entry-"]')).not.toBeNull();
    return entry;
  }

  it("db:query resolving undefined fails closed with a visible invalid-result entry", async () => {
    mockQueryResolving(undefined);

    const caught = await catchQuery("SELECT 1");

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("invalid db:query result");
    expectInvalidResultEntry("SELECT 1");
  });

  it("db:query resolving null fails closed with a visible invalid-result entry", async () => {
    mockQueryResolving(null);

    const caught = await catchQuery("SELECT 1");

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("invalid db:query result");
    expectInvalidResultEntry("SELECT 1");
  });

  it("db:query resolving {rowCount} without rows fails closed with a visible invalid-result entry", async () => {
    mockQueryResolving({ rowCount: 1 });

    const caught = await catchQuery("SELECT 1");

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("invalid db:query result");
    const entry = expectInvalidResultEntry("SELECT 1");
    expect(entry.error).toContain("rowCount");
  });

  it("zero-row rows:[] stays a success with a visible empty state and no error", async () => {
    mockQueryResolving({ rows: [], rowCount: 0 });

    await queryHandler()("SELECT 1");

    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toBeUndefined();
    expect(entry.result).toEqual([]);
    expect(entry.rowCount).toBe(0);
    expect(document.body.textContent).toContain("(no rows returned)");
    expect(document.body.textContent).toContain("0 rows");
  });
});

// ===========================================================================
// cy.query guard hardening (GUA-1..GUA-3)
// ===========================================================================
describe("cy.query guard hardening (GUA-1..GUA-3)", () => {
  let dbQueriesStore: unknown[];
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearDbStore();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<any>;
  }

  function mockQueryTasks(resolvedQuery: (args?: Record<string, unknown>) => unknown) {
    const task = vi.fn((taskName: string, args?: Record<string, unknown>) => {
      if (taskName === "db:getConfig") {
        return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
      }
      if (taskName === "db:query") {
        return Promise.resolve(resolvedQuery(args));
      }
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  async function catchQuery(...args: unknown[]) {
    let caught: unknown;
    try {
      await queryHandler()(...args);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  it("linked single-arg: caller sends {query} only and the handler Pool-hit returns {rows,rowCount}", async () => {
    // Signals-like env on both layers: the caller resolves its connectionId
    // from the expose snapshot while the Node handler resolves the same
    // endpoint from CYPRESS_DB_* so the pooled path is hit.
    vi.stubEnv("CYPRESS_DB_HOST", "localhost");
    vi.stubEnv("CYPRESS_DB_PORT", "5432");
    vi.stubEnv("CYPRESS_DB_NAME", "test_db");
    vi.stubEnv("CYPRESS_DB_USER", "postgres");
    vi.stubEnv("CYPRESS_DB_PASSWORD", "");
    const { setupDatabaseTasks } = (await import("./node/tasks")) as unknown as {
      setupDatabaseTasks: (
        on: Record<string, unknown>,
        options?: Record<string, unknown>,
      ) => { dbTaskPrefix: string };
    };
    const on = vi.fn();
    setupDatabaseTasks(on as unknown as Record<string, unknown>);
    const tasks = on.mock.calls.find(([event]) => event === "task")?.[1] as Record<
      string,
      (args: Record<string, unknown>) => Promise<unknown>
    >;
    pgRefs.mockPoolQuery.mockResolvedValue({ rows: [{ value: 1 }], rowCount: 1 });

    const task = vi.fn((taskName: string, args?: Record<string, unknown>) => {
      if (taskName === "db:getConfig") {
        return Promise.resolve({ host: "localhost", port: 5432, database: "test_db" });
      }
      if (taskName === "db:query") {
        const dbQueryTask = tasks["db:query"];
        if (!dbQueryTask) return Promise.reject(new Error("db:query task missing"));
        return dbQueryTask(args ?? {});
      }
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const result = (await queryHandler()("SELECT 1")) as { rows: unknown[]; rowCount: number };

    // Caller layer: single-arg sends {query} only.
    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1" });
    // Handler layer: pooled single-arg pool.query hit returns the shape.
    expect(pgRefs.mockPoolQuery).toHaveBeenCalledWith("SELECT 1");
    expect(result.rows).toEqual([{ value: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(dbQueriesStore).toHaveLength(1);
    expect((dbQueriesStore[0] as Record<string, unknown>).error).toBeUndefined();
  });

  it("values=[] on a placeholder-less SELECT still succeeds", async () => {
    const task = mockQueryTasks(() => ({ rows: [{ value: 1 }], rowCount: 1 }));

    const result = (await queryHandler()("SELECT 1", [])) as {
      rows: unknown[];
      values?: unknown[];
    };

    expect(task.mock.calls[0]?.[1]).toEqual({ query: "SELECT 1", values: [] });
    expect(result.rows).toEqual([{ value: 1 }]);
    expect(result.values).toEqual([]);
    expect(dbQueriesStore).toHaveLength(1);
    expect((dbQueriesStore[0] as Record<string, unknown>).error).toBeUndefined();
  });

  it("connectionOptions query/values keys do not clobber the positional arguments", async () => {
    const task = mockQueryTasks(() => ({ rows: [], rowCount: 0 }));
    const poisonous = {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
      query: "SELECT evil",
      values: ["evil"],
    };

    await queryHandler()("SELECT 1", [], poisonous);

    expect(task.mock.calls[0]?.[1]).toEqual({
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
      query: "SELECT 1",
      values: [],
    });
  });

  it("object second-arg with query/values keys keeps the positional query and sends no values", async () => {
    const task = mockQueryTasks(() => ({ rows: [{ value: 1 }], rowCount: 1 }));

    await queryHandler()("SELECT 1", {
      database: "partial_db",
      query: "SELECT evil",
      values: ["evil"],
    });

    expect(task.mock.calls[0]?.[1]).toEqual({ database: "partial_db", query: "SELECT 1" });
    expect(task.mock.calls[0]?.[1]).not.toHaveProperty("values");
  });

  it("QIR failure evidence carries task name, connectionId, arg keys, typeof and received", async () => {
    mockQueryTasks(() => undefined);

    const caught = await catchQuery("SELECT 1");

    const message = (caught as Error).message;
    expect(message).toContain("cy.query failed");
    expect(message).toContain("db:query");
    expect(message).toContain("localhost:5432/test_db");
    expect(message).toContain("queryArgs keys: [query]");
    expect(message).toContain("typeof result: undefined");
    expect(message).toContain("got undefined");
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toContain("db:query");
    expect(entry.error).toContain("localhost:5432/test_db");
    expect(entry.error).toContain("queryArgs keys: [query]");
  });

  it("QIR failure evidence carries the prefixed task name when dbTaskPrefix is set", async () => {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key === "dbTaskPrefix") return "myapp_";
      if (key === "dbHost") return "localhost";
      if (key === "dbPort") return "5432";
      if (key === "dbDatabase") return "test_db";
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
    const task = vi.fn((taskName: string) => {
      if (taskName === "myapp_db:query") {
        return Promise.resolve(null);
      }
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const caught = await catchQuery("SELECT 1");

    expect((caught as Error).message).toContain("myapp_db:query");
    expect((caught as Error).message).toContain("typeof result: object");
    expect((caught as Error).message).toContain("got null");
  });
});

// ===========================================================================
// cy.query flattened chain (FL-1)
// ===========================================================================
describe("cy.query flattened chain (FL-1)", () => {
  let dbQueriesStore: unknown[];
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearDbStore();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<Record<string, any>>;
  }

  function mockExposeSnapshot(host: string, port: string, database: string) {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key === "dbHost") return host;
      if (key === "dbPort") return port;
      if (key === "dbDatabase") return database;
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
  }

  function mockSingleQuery(resolved: unknown) {
    const task = vi.fn((taskName: string) => {
      if (taskName === "db:query") return Promise.resolve(resolved);
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  it("minimal SELECT yields a defined DbQueryResponse through exactly one task", async () => {
    const task = mockSingleQuery({ rows: [{ one: 1 }], rowCount: 1 });

    const result = await queryHandler()("SELECT 1 AS one");

    expect(task).toHaveBeenCalledTimes(1);
    expect(task.mock.calls[0]?.[0]).toBe("db:query");
    expect(result).toBeDefined();
    expect(result.rows).toEqual([{ one: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(result.query).toBe("SELECT 1 AS one");
    expect(typeof result.duration).toBe("number");
  });

  it("rowCount null from a legacy handler falls back to rows length (panel parity)", async () => {
    const rows = [{ one: 1 }, { two: 2 }];
    mockSingleQuery({ rows, rowCount: null });

    const result = await queryHandler()("SELECT 1");

    expect(result.rows).toEqual(rows);
    expect(result.rowCount).toBe(2);
  });

  it("wide SELECT yields every row and column", async () => {
    const rows = [
      { id: 1, email: "a@example.test", active: true },
      { id: 2, email: "b@example.test", active: false },
    ];
    mockSingleQuery({ rows, rowCount: rows.length });

    const result = await queryHandler()("SELECT id, email, active FROM users");

    expect(result.rows).toEqual(rows);
    expect(result.rowCount).toBe(2);
  });

  it("sync resolution prefers overrides over the expose snapshot", async () => {
    mockExposeSnapshot("snapshot.example.test", "5433", "snapshot_db");
    mockSingleQuery({ rows: [], rowCount: 0 });

    await queryHandler()("SELECT 1", {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
      user: "override_user",
      password: "override_password",
    });

    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("override.example.test:5544/override_db");
    expect(entry.database).toBe("override_db");
  });

  it("sync resolution uses the expose snapshot when no overrides are supplied", async () => {
    mockExposeSnapshot("snapshot.example.test", "5433", "snapshot_db");
    const task = mockSingleQuery({ rows: [], rowCount: 0 });

    await queryHandler()("SELECT 1");

    expect(task).toHaveBeenCalledTimes(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("snapshot.example.test:5433/snapshot_db");
    expect(entry.database).toBe("snapshot_db");
  });

  it("present-but-empty snapshot segments fail closed (empty is not an endpoint)", async () => {
    // '' es lo que escribe setupDatabaseTasks sin env: no identifica endpoint.
    // Contradice al viejo fallback silencioso a localhost (rama fail-closed
    // antes inalcanzable por el '' del writer).
    mockExposeSnapshot("", "", "");
    const task = mockSingleQuery({ rows: [], rowCount: 0 });

    let thrown: unknown;
    try {
      await queryHandler()("SELECT 1");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("database connection is unknown");
    expect(task).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Whitelist de transporte http (AUDIT-T3): internos del plugin nunca al transporte
// ---------------------------------------------------------------------------
describe("http transport whitelist (AUDIT-T3)", () => {
  beforeAll(async () => {
    await import("./index");
  });

  it("passes only documented cy.request fields, never plugin internals", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      status: 200,
      body: { ok: true },
      headers: {},
      statusText: "OK",
      cookies: [],
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;
    const httpHandler = capturedCommands["http"] as (...args: unknown[]) => Promise<unknown>;
    await httpHandler({
      url: "https://api.example.com/data",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { title: "t" },
      qs: { page: "1" },
      auth: { username: "u", password: "p" },
      expect: { status: 200 },
      retry: { retries: 2, delay: 0 },
      redact: false,
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const sent = mockRequest.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toEqual({
      url: "https://api.example.com/data",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { title: "t" },
      qs: { page: "1" },
      auth: { username: "u", password: "p" },
      log: false,
      failOnStatusCode: false,
    });
  });
});

// ---------------------------------------------------------------------------
// Política de retry refinada (PH2-T1, S3): 5xx + red + 408/429, backoff exponencial
// ---------------------------------------------------------------------------
describe("http retry refinado (PH2-T1)", () => {
  let apiCallsStore: unknown[];
  let clearStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    apiCallsStore = stores.apiCalls as unknown[];
    clearStore = stores.clearApiCalls;
  });

  beforeEach(() => {
    clearStore();
  });

  function httpHandler() {
    return capturedCommands["http"] as (options: unknown) => Promise<Record<string, any>>;
  }

  function mockRequestSequence(responses: Array<{ status: number; body?: unknown } | Error>) {
    const mockRequest = vi.fn();
    for (const r of responses) {
      if (r instanceof Error) mockRequest.mockRejectedValueOnce(r);
      else
        mockRequest.mockResolvedValueOnce({
          status: r.status,
          statusText: "Status",
          headers: {},
          body: r.body ?? {},
          cookies: [],
        });
    }
    (globalThis.cy as unknown as Record<string, unknown>).request = mockRequest;
    return mockRequest;
  }

  function waitCalls(): unknown[] {
    return (globalThis.cy as unknown as { wait: ReturnType<typeof vi.fn> }).wait.mock.calls.map(
      ([ms]) => ms,
    );
  }

  it("isRetryableStatus: 5xx, 408 y 429 sí; 2xx/3xx/otros 4xx no", async () => {
    const { isRetryableStatus } = await import("./commands/http");
    for (const s of [500, 502, 503, 599, 408, 429]) expect(isRetryableStatus(s)).toBe(true);
    for (const s of [200, 201, 204, 301, 400, 401, 403, 404, 422])
      expect(isRetryableStatus(s)).toBe(false);
  });

  it("retryBackoffMs: exponencial sobre delay base", async () => {
    const { retryBackoffMs } = await import("./commands/http");
    expect(retryBackoffMs(50, 1)).toBe(50);
    expect(retryBackoffMs(50, 2)).toBe(100);
    expect(retryBackoffMs(50, 3)).toBe(200);
    expect(retryBackoffMs(0, 2)).toBe(0);
  });

  it("reintenta 500 y resuelve al recuperarse, con backoff y attempts", async () => {
    const mockRequest = mockRequestSequence([
      { status: 500, body: { e: 1 } },
      { status: 500, body: { e: 2 } },
      { status: 200, body: { ok: true } },
    ]);
    const result = await httpHandler()({
      url: "https://api.example.com/flaky",
      method: "GET",
      retry: { retries: 2, delay: 50 },
    });
    expect(mockRequest).toHaveBeenCalledTimes(3);
    const waits = waitCalls().map(Number);
    expect(waits).toHaveLength(2);
    expect(waits[0]).toBeGreaterThanOrEqual(40);
    expect(waits[0]).toBeLessThanOrEqual(60);
    expect(waits[1]).toBeGreaterThanOrEqual(80);
    expect(waits[1]).toBeLessThanOrEqual(120);
    expect(result.status).toBe(200);
    expect(result.attempts).toHaveLength(3);
    expect(result.retryCount).toBe(2);
  });

  it("S5: attempts son snapshots planos y el resultado no contiene ciclos", async () => {
    mockRequestSequence([
      { status: 500, body: { e: 1 } },
      { status: 200, body: { ok: true } },
    ]);
    const result = (await httpHandler()({
      url: "https://api.example.com/flaky",
      method: "GET",
      retry: { retries: 1, delay: 0 },
    })) as Record<string, any>;
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts.at(-1)).not.toBe(result);
    expect("attempts" in (result.attempts.at(-1) as object)).toBe(false);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(() => structuredClone(result)).not.toThrow();
  });

  it("S5: el entry de fallo con retry tampoco tiene ciclo", async () => {
    mockRequestSequence([{ status: 500 }, { status: 500 }]);
    await expect(
      httpHandler()({
        url: "https://api.example.com/down",
        method: "GET",
        retry: { retries: 1, delay: 0 },
      }),
    ).rejects.toThrow("500");
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response.attempts).toHaveLength(2);
    expect(entry.response.attempts.at(-1)).not.toBe(entry.response);
    expect(() => JSON.stringify(entry.response)).not.toThrow();
  });

  it("agota reintentos en 500 y lanza por defecto", async () => {
    const mockRequest = mockRequestSequence([{ status: 500 }, { status: 500 }, { status: 500 }]);
    await expect(
      httpHandler()({
        url: "https://api.example.com/down",
        method: "GET",
        retry: { retries: 2, delay: 50 },
      }),
    ).rejects.toThrow("500");
    expect(mockRequest).toHaveBeenCalledTimes(3);
    const waitsExhaust = waitCalls().map(Number);
    expect(waitsExhaust).toHaveLength(2);
    expect(waitsExhaust[0]).toBeGreaterThanOrEqual(40);
    expect(waitsExhaust[0]).toBeLessThanOrEqual(60);
    expect(waitsExhaust[1]).toBeGreaterThanOrEqual(80);
    expect(waitsExhaust[1]).toBeLessThanOrEqual(120);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response.attempts).toHaveLength(3);
    expect(entry.response.retryCount).toBe(2);
  });

  it("agota reintentos en 500 y retorna con failOnStatusCode:false", async () => {
    const mockRequest = mockRequestSequence([{ status: 500 }, { status: 500 }]);
    const result = await httpHandler()({
      url: "https://api.example.com/down",
      method: "GET",
      retry: { retries: 1, delay: 10 },
      failOnStatusCode: false,
    });
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(500);
    expect(result.retryCount).toBe(1);
  });

  it("no reintenta 400 y lanza de inmediato por defecto", async () => {
    const mockRequest = mockRequestSequence([{ status: 400, body: { e: "bad" } }]);
    await expect(
      httpHandler()({
        url: "https://api.example.com/bad",
        method: "GET",
        retry: { retries: 3, delay: 10 },
      }),
    ).rejects.toThrow("400");
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(waitCalls()).toEqual([]);
  });

  it("no reintenta 400 y retorna de inmediato con failOnStatusCode:false", async () => {
    const mockRequest = mockRequestSequence([{ status: 404, body: {} }]);
    const result = await httpHandler()({
      url: "https://api.example.com/missing",
      method: "GET",
      retry: { retries: 3, delay: 10 },
      failOnStatusCode: false,
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(404);
    expect(result.attempts).toHaveLength(1);
    expect(result.retryCount).toBe(0);
  });

  it("el rechazo de transporte no reintenta: entry degradada y relanza un Error redactado", async () => {
    const boom = new Error("getaddrinfo ENOTFOUND example.test");
    const mockRequest = mockRequestSequence([boom, boom]);
    let caught: unknown;
    try {
      await httpHandler()({
        url: "https://example.test/x",
        method: "GET",
        retry: { retries: 2, delay: 5 },
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(boom);
    expect((caught as Error).message).toContain("cy.http request failed");
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(waitCalls()).toEqual([]);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toBeNull();
    expect(entry.error).toContain("ENOTFOUND");
  });

  it("P1: POST con retry se suprime a un intento (no duplica side effects)", async () => {
    const mockRequest = mockRequestSequence([{ status: 500 }, { status: 500 }]);
    await expect(
      httpHandler()({
        url: "https://api.example.com/users",
        method: "POST",
        body: { name: "Ada" },
        retry: { retries: 2, delay: 10 },
        failOnStatusCode: false,
      }),
    ).resolves.toMatchObject({ status: 500 });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(waitCalls()).toEqual([]);
  });

  it("P1: normalizeRetryOptions cota y valida", async () => {
    const { normalizeRetryOptions, isIdempotentMethod } = await import("./commands/http");
    expect(isIdempotentMethod("GET")).toBe(true);
    expect(isIdempotentMethod("PUT")).toBe(true);
    expect(isIdempotentMethod("POST")).toBe(false);
    expect(isIdempotentMethod("PATCH")).toBe(false);
    expect(normalizeRetryOptions({ retries: 2, delay: 10 }, "GET")).toEqual({
      retries: 2,
      delay: 10,
    });
    expect(normalizeRetryOptions({ retries: 2, delay: 10 }, "POST")).toBeUndefined();
    expect(normalizeRetryOptions({ retries: -1, delay: 10 }, "GET")).toBeUndefined();
    expect(normalizeRetryOptions({ retries: 99, delay: 10 }, "GET")?.retries).toBe(5);
    expect(normalizeRetryOptions({ retries: 2, delay: -5 }, "GET")).toEqual({
      retries: 2,
      delay: 0,
    });
  });

  it("P1: retryDelayMs honra Retry-After como mínimo y cota el cap", async () => {
    const { retryDelayMs } = await import("./commands/http");
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      expect(retryDelayMs(10, 1, { "Retry-After": "5" })).toBe(5000);
      expect(retryDelayMs(60_000, 1)).toBeLessThanOrEqual(10_000);
      expect(retryDelayMs(0, 2)).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("P2: gzip/encoding/timeout llegan al transporte (no se descartan)", async () => {
    const mockRequest = mockRequestSequence([{ status: 200, body: { ok: true } }]);
    const result = await httpHandler()({
      url: "https://api.example.com/plain",
      method: "GET",
      gzip: false,
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(200);
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({ gzip: false, encoding: "utf8", timeout: 5000, log: false }),
    );
  });
});

// ---------------------------------------------------------------------------
// Redacción de errores lanzados (S4): el canal CI/AUT-visible no lleva SQL
// crudo, bind values, headers ni credenciales. Las entradas del panel siguen
// ricas (proyecciones crudas para aserciones + logs redactados).
// ---------------------------------------------------------------------------
describe("thrown-error redaction (S4)", () => {
  const SQL_CANARY = "CANARY_SQL_7f3a";
  const HTTP_CANARY = "CANARY_HTTP_9f3a";
  let dbQueriesStore: unknown[];
  let apiCallsStore: unknown[];
  let clearDbStore: () => void;
  let clearApiStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    apiCallsStore = stores.apiCalls as unknown[];
    clearDbStore = stores.clearDbQueries;
    clearApiStore = stores.clearApiCalls;
  });

  beforeEach(() => {
    clearDbStore();
    clearApiStore();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<unknown>;
  }

  function httpHandler() {
    return capturedCommands["http"] as (options: unknown) => Promise<Record<string, any>>;
  }

  function mockExposeWithoutSnapshot() {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
  }

  async function catchQuery(...args: unknown[]) {
    let caught: unknown;
    try {
      await queryHandler()(...args);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  async function catchHttp(options: unknown) {
    let caught: unknown;
    try {
      await httpHandler()(options);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  it("cy.query sync-degraded: el Error redacta el SQL y los bind values; la entrada conserva el detalle", async () => {
    mockExposeWithoutSnapshot();
    const task = vi.fn().mockRejectedValue(new Error("Unexpected task"));
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    const sql = `SELECT * FROM users WHERE password = '${SQL_CANARY}'`;

    const caught = await catchQuery(sql, [`bind-${SQL_CANARY}`]);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("cy.query failed");
    expect(message).toContain("connection is unknown");
    expect(message).toContain("***");
    expect(message).not.toContain(SQL_CANARY);
    expect(message).not.toContain("SELECT");
    expect(task).not.toHaveBeenCalled();
    // Panel: la entrada mantiene la query cruda y el detalle completo.
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.query).toBe(sql);
    expect(entry.error).toContain(SQL_CANARY);
  });

  it("cy.query invalid result: el Error redacta el SQL y conserva las claves de diagnóstico", async () => {
    const task = vi.fn((taskName: string) => {
      if (taskName === "db:query") return Promise.resolve({ rowCount: 1 });
      return Promise.reject(new Error(`Unexpected task: ${taskName}`));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    const sql = `UPDATE accounts SET token = '${SQL_CANARY}'`;

    const caught = await catchQuery(sql);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("invalid db:query result");
    expect(message).toContain("localhost:5432/test_db");
    expect(message).toContain("queryArgs keys: [query]");
    expect(message).toContain("***");
    expect(message).not.toContain(SQL_CANARY);
    expect(message).not.toContain("UPDATE");
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.query).toBe(sql);
    expect(entry.error).toContain(SQL_CANARY);
  });

  it("cy.http H1 transport rejection: el Error no filtra URL, headers ni auth del request", async () => {
    const transportError = Object.assign(
      new Error(`request to https://api.example.test/boom?token=${HTTP_CANARY} failed`),
      { code: "ECONNREFUSED" },
    );
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(transportError);

    const caught = await catchHttp({
      url: `https://api.example.test/boom?token=${HTTP_CANARY}`,
      method: "GET",
      headers: { authorization: `Bearer ${HTTP_CANARY}` },
      auth: { username: `user-${HTTP_CANARY}`, password: HTTP_CANARY },
    });

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(transportError);
    const message = (caught as Error).message;
    expect(message).toContain("cy.http request failed");
    expect(message).toContain("GET");
    expect(message).toContain("ECONNREFUSED");
    for (const secret of [HTTP_CANARY, `user-${HTTP_CANARY}`, "Bearer"]) {
      expect(message).not.toContain(secret);
    }
    // Panel: la entrada degradada conserva el mensaje crudo del rechazo.
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toBeNull();
    expect(entry.error).toContain(HTTP_CANARY);
  });

  it("cy.http H1 rejection carrying status: el Error expone estado no sensible y ningún secreto", async () => {
    const rejection = {
      status: 502,
      statusText: "Bad Gateway",
      headers: { "x-api-key": HTTP_CANARY },
      body: { token: HTTP_CANARY },
      message: `Bad Gateway for key ${HTTP_CANARY}`,
    };
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(rejection);

    const caught = await catchHttp({ url: "https://api.example.test/gateway", method: "GET" });

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(rejection);
    const message = (caught as Error).message;
    expect(message).toContain("cy.http request failed");
    expect(message).toContain("status 502");
    expect(message).not.toContain(HTTP_CANARY);
    expect(message).not.toContain("x-api-key");
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.response).toMatchObject({ status: 502, body: { token: HTTP_CANARY } });
    expect(entry.error).toContain(HTTP_CANARY);
  });

  it("cy.http H1: el override `redact: false` no debilita el Error lanzado (sólo logs y paneles)", async () => {
    const transportError = new Error(
      `connect failed for https://api.example.test/opt-out?token=${HTTP_CANARY}`,
    );
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(transportError);

    const caught = await catchHttp({
      url: `https://user:${HTTP_CANARY}@api.example.test/opt-out?token=${HTTP_CANARY}`,
      method: "GET",
      redact: false,
    });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("cy.http request failed");
    // Userinfo y query string siguen enmascarados aunque la llamada opte por
    // `redact: false`: ese override cubre logs y paneles, no el Error.
    expect(message).not.toContain(HTTP_CANARY);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect((entry.request as Record<string, unknown>).url).toContain(HTTP_CANARY);
    expect(entry.error).toContain(HTTP_CANARY);
  });
});

// ===========================================================================
// 1.5.0 strict errors (#4 #5 #6 #8 #16)
// ===========================================================================
describe("1.5.0 strict errors (#4 #5 #6 #8 #16)", () => {
  const SQL_CANARY = "CANARY_SQL_1f5a";
  const CONN_CANARY = "CANARY_CONN_2b7c";
  const BIND_CANARY = "CANARY_BIND_3c9d";
  const ROW_CANARY = "CANARY_ROW_4d1e";
  const HTTP_CANARY = "CANARY_HTTP_5e2f";
  let dbQueriesStore: unknown[];
  let apiCallsStore: unknown[];
  let clearDbStore: () => void;
  let clearApiStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    dbQueriesStore = stores.dbQueries as unknown[];
    apiCallsStore = stores.apiCalls as unknown[];
    clearDbStore = stores.clearDbQueries;
    clearApiStore = stores.clearApiCalls;
  });

  beforeEach(() => {
    clearDbStore();
    clearApiStore();
  });

  function queryHandler() {
    return capturedCommands["query"] as (...args: unknown[]) => Promise<unknown>;
  }

  function httpHandler() {
    return capturedCommands["http"] as (options: unknown) => Promise<Record<string, any>>;
  }

  function mockExpose(overrides: Record<string, unknown>) {
    cypressExposeMock.mockImplementation((key: string) => {
      if (key in overrides) return overrides[key];
      if (key === "CYPRESS_PLUGIN_DEBUG") return false;
      if (key === "snapshotOnly") return false;
      if (key === "dbTaskPrefix") return "";
      if (key === "hideCredentialsOptions")
        return { headers: true, auth: true, body: true, query: true };
      return undefined;
    });
  }

  function mockDbTasks(options: { queryError?: unknown; queryResult?: unknown } = {}) {
    const task = vi.fn((taskName: string, _args?: Record<string, unknown>) => {
      if (taskName !== "db:query") throw new Error(`Unexpected task: ${taskName}`);
      // #5: mismo contrato que el handler Node (envelope) bajo un Chainable fiel.
      return chainable(
        Promise.resolve(
          options.queryError === undefined
            ? (options.queryResult ?? { rows: [{ value: 1 }], rowCount: 1 })
            : dbQueryFailure(options.queryError),
        ),
      );
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;
    return task;
  }

  async function catchQuery(...args: unknown[]) {
    let caught: unknown;
    try {
      await queryHandler()(...args);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  async function catchHttp(options: unknown) {
    let caught: unknown;
    try {
      await httpHandler()(options);
    } catch (e) {
      caught = e;
    }
    return caught;
  }

  // -------------------------------------------------------------------------
  // #4 — fail closed when neither overrides nor the snapshot identify an endpoint
  // -------------------------------------------------------------------------
  it("#4: empty connectionOptions with no snapshot fails closed without echoing SQL or option values", async () => {
    mockExpose({});
    const task = mockDbTasks();
    const sql = `SELECT * FROM users WHERE token = '${SQL_CANARY}'`;

    const caught = await catchQuery(sql, [BIND_CANARY], { note: CONN_CANARY });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("database connection is unknown");
    expect(message).not.toContain(SQL_CANARY);
    expect(message).not.toContain(CONN_CANARY);
    expect(message).not.toContain(BIND_CANARY);
    expect(message).not.toContain("SELECT");
    expect(task).not.toHaveBeenCalled();
    // Panel: la entrada conserva el detalle crudo para diagnóstico.
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("unknown");
    expect(entry.query).toBe(sql);
    expect(entry.error).toContain(SQL_CANARY);
  });

  it("#4: blank connection keys are not intent — still fails closed with no snapshot", async () => {
    mockExpose({});
    const task = mockDbTasks();

    const caught = await catchQuery(`SELECT '${SQL_CANARY}'`, {
      host: "",
      database: "",
      port: undefined,
    });

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("database connection is unknown");
    expect((caught as Error).message).not.toContain(SQL_CANARY);
    expect(task).not.toHaveBeenCalled();
  });

  it("#4: a partial snapshot with host set is intent and proceeds", async () => {
    mockExpose({ dbHost: "snapshot.example.test" });
    const task = mockDbTasks({ queryResult: { rows: [], rowCount: 0 } });

    await queryHandler()("SELECT 1");

    expect(task).toHaveBeenCalledTimes(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("snapshot.example.test:5432/test_db");
    expect(entry.connectionId).not.toContain("undefined");
  });

  it("#4/S11: user/password-only overrides without a snapshot fail closed — credentials are not an endpoint", async () => {
    mockExpose({});
    const task = mockDbTasks();
    const sql = `SELECT '${SQL_CANARY}'`;

    const caught = await catchQuery(sql, {
      user: CONN_CANARY,
      password: CONN_CANARY,
    });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("database connection is unknown");
    expect(message).not.toContain(CONN_CANARY);
    expect(message).not.toContain(SQL_CANARY);
    expect(task).not.toHaveBeenCalled();
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("unknown");
    expect(entry.database).toBe("unknown");
    expect(entry.query).toBe(sql);
  });

  it("S11: user/password-only overrides with a setup snapshot proceed via the snapshot endpoint", async () => {
    mockExpose({
      dbHost: "snapshot.example.test",
      dbPort: "5433",
      dbDatabase: "snapshot_db",
    });
    const task = mockDbTasks({ queryResult: { rows: [], rowCount: 0 } });

    await queryHandler()("SELECT 1", {
      user: "override_user",
      password: "override_password",
    });

    expect(task).toHaveBeenCalledTimes(1);
    expect(task.mock.calls[0]?.[1]).toEqual({
      query: "SELECT 1",
      user: "override_user",
      password: "override_password",
    });
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.connectionId).toBe("snapshot.example.test:5433/snapshot_db");
    expect(entry.database).toBe("snapshot_db");
  });

  // -------------------------------------------------------------------------
  // #5 — strict D2: wrap the db:query rejection, never echo the pg detail
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // #5 — S3: `db:query` nunca rechaza; devuelve envelope {ok:false, code,
  // message} y el browser lanza el Error redactado él mismo. El reject handler
  // del Chainable no existe (`then(fn, options)`), así que este test usa un
  // doble fiel a Cypress en vez de un Promise nativo.
  // -------------------------------------------------------------------------
  it("#5: envelope {ok:false} bajo un Chainable fiel produce el Error redactado; el panel conserva el detalle", async () => {
    const dbError = Object.assign(
      new Error(
        `duplicate key value violates unique constraint "users_email_key" ` +
          `(email)=('leak-${ROW_CANARY}@example.test')`,
      ),
      { code: "23505" },
    );
    const task = vi.fn((taskName: string) => {
      if (taskName !== "db:query") {
        return chainable(Promise.reject(new Error(`Unexpected task: ${taskName}`)));
      }
      return chainable(
        Promise.resolve({ ok: false as const, code: "23505", message: dbError.message }),
      );
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    const caught = await catchQuery(`INSERT INTO users VALUES ('${SQL_CANARY}')`);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toBe(
      "cy.query failed: db:query rejected (postgres 23505) — connectionId localhost:5432/test_db",
    );
    expect(message).not.toContain(ROW_CANARY);
    expect(message).not.toContain(SQL_CANARY);
    expect(message).not.toContain("users_email_key");
    expect(message).not.toContain("duplicate key");
    // S4: la entrada del panel conserva el detalle crudo del envelope.
    expect(dbQueriesStore).toHaveLength(1);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toContain(ROW_CANARY);
    expect(entry.error).toContain("users_email_key");
    expect(entry.result).toBeNull();
  });

  it("#5: el envelope se maneja igual con un doble Promise nativo (ambos desenlaces del probe)", async () => {
    mockDbTasks({ queryError: Object.assign(new Error(`boom ${ROW_CANARY}`), { code: "42P01" }) });

    const caught = await catchQuery("SELECT 1");

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(
      "cy.query failed: db:query rejected (postgres 42P01) — connectionId localhost:5432/test_db",
    );
    expect((caught as Error).message).not.toContain(ROW_CANARY);
    expect((dbQueriesStore[0] as Record<string, any>).error).toContain(ROW_CANARY);
  });

  it("#5: cy.query no depende de un reject handler del Chainable (then de un solo callback)", async () => {
    let receivedArgs = -1;
    const task = vi.fn((taskName: string) => {
      if (taskName !== "db:query") throw new Error(`Unexpected task: ${taskName}`);
      return {
        // eslint-disable-next-line unicorn/no-thenable -- doble deliberado: registra la aridad del `then` de Cypress
        then: (...thenArgs: unknown[]) => {
          receivedArgs = thenArgs.length;
          return Promise.resolve({ rows: [{ value: 1 }], rowCount: 1 });
        },
      };
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    await queryHandler()("SELECT 1");

    // Un segundo callback se interpretaría como `options` y se descartaría.
    expect(receivedArgs).toBe(1);
  });

  it("#5: D2 wraps a coded rejection without echoing the pg row detail; the panel keeps it", async () => {
    const dbError = Object.assign(
      new Error(
        `duplicate key value violates unique constraint "users_email_key" ` +
          `(email)=('leak-${ROW_CANARY}@example.test')`,
      ),
      { code: "23505" },
    );
    mockDbTasks({ queryError: dbError });

    const caught = await catchQuery(`INSERT INTO users VALUES ('${SQL_CANARY}')`);

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(dbError);
    const message = (caught as Error).message;
    expect(message).toBe(
      "cy.query failed: db:query rejected (postgres 23505) — connectionId localhost:5432/test_db",
    );
    expect(message).not.toContain(ROW_CANARY);
    expect(message).not.toContain(SQL_CANARY);
    expect(message).not.toContain("users_email_key");
    expect(message).not.toContain("duplicate key");
    // S4: el panel conserva el detalle completo.
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toContain(ROW_CANARY);
    expect(entry.error).toContain("users_email_key");
  });

  it("#5: D2 without a postgres code renders unknown cause and the resolved connectionId", async () => {
    mockDbTasks({ queryError: new Error(`boom ${ROW_CANARY}`) });

    const caught = await catchQuery("SELECT 1", {
      host: "override.example.test",
      port: 5544,
      database: "override_db",
    });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toBe(
      "cy.query failed: db:query rejected (unknown cause) — connectionId " +
        "override.example.test:5544/override_db",
    );
    expect(message).not.toContain(ROW_CANARY);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toContain(ROW_CANARY);
  });

  // -------------------------------------------------------------------------
  // #6 — bounded `received` in the thrown error, full in the panel
  // -------------------------------------------------------------------------
  it("#6: invalid-result received is truncated in the Error and kept whole in the panel", async () => {
    const hugeReceived = { rowCount: 1, pad: "A".repeat(2000), secret: ROW_CANARY };
    mockDbTasks({ queryResult: hugeReceived });

    const caught = await catchQuery(`UPDATE accounts SET token = '${SQL_CANARY}'`);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("invalid db:query result");
    expect(message).toContain("truncated");
    expect(message).toContain("localhost:5432/test_db");
    expect(message).toContain("queryArgs keys: [query]");
    expect(message).not.toContain(ROW_CANARY);
    expect(message).not.toContain(SQL_CANARY);
    // Bound: la parte recibida no puede crecer con el valor inválido.
    expect(message.length).toBeLessThan(1200);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(entry.error).toContain(ROW_CANARY);
    expect(entry.error.length).toBeGreaterThan(2000);
  });

  // -------------------------------------------------------------------------
  // #8 — identifier enrichment for transport rejections without code/status
  // -------------------------------------------------------------------------
  it("#8: refused transport rejection identifies by redacted origin + (refused), not 'CypressError'/'0'", async () => {
    const transportError = Object.assign(
      new Error(`connect ECONNREFUSED https://api.example.test/refused?token=${HTTP_CANARY}`),
      { name: "CypressError", code: 0 },
    );
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(transportError);

    const caught = await catchHttp({
      url: `https://api.example.test/refused?token=${HTTP_CANARY}`,
      method: "GET",
    });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    // Forma exacta: método + origen redactado + identificador útil + clasificación.
    expect(message).toBe(
      "cy.http request failed: GET https://api.example.test/refused?token=*** " +
        "(transport error: unknown rejection) (refused)",
    );
    expect(message).not.toContain(HTTP_CANARY);
    expect(message).not.toContain("CypressError");
    expect(message).not.toContain("ECONNREFUSED https");
    // El detalle crudo queda en el panel.
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.error).toContain(HTTP_CANARY);
  });

  it("#8: timeout transport rejection is classified as (timeout) without echoing the message", async () => {
    const transportError = Object.assign(
      new Error(`connect ETIMEDOUT 10.9.9.9:443 for token ${HTTP_CANARY}`),
      { name: "CypressError", code: 0 },
    );
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(transportError);

    const caught = await catchHttp({
      url: `https://api.example.test/slow?token=${HTTP_CANARY}`,
      method: "GET",
    });

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("cy.http request failed");
    expect(message).toContain("(timeout)");
    expect(message).not.toContain("(refused)");
    expect(message).not.toContain(HTTP_CANARY);
    expect(message).not.toContain("10.9.9.9");
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(entry.error).toContain(HTTP_CANARY);
  });

  // -------------------------------------------------------------------------
  // #16 — toErrorMessage never throws (null-prototype / circular / hostile)
  // -------------------------------------------------------------------------
  it("#16: toErrorMessage survives null-prototype, circular and throwing-toString values", async () => {
    const { toErrorMessage } = (await import("./support/debug")) as unknown as {
      toErrorMessage: (err: unknown) => string;
    };

    const nullPrototype = Object.create(null) as Record<string, unknown>;
    nullPrototype.message = undefined;
    nullPrototype.secret = ROW_CANARY;

    let nullProtoMessage = "";
    expect(() => {
      nullProtoMessage = toErrorMessage(nullPrototype);
    }).not.toThrow();
    expect(typeof nullProtoMessage).toBe("string");
    expect(nullProtoMessage.length).toBeGreaterThan(0);

    const circular: Record<string, unknown> = { name: "weird" };
    circular.self = circular;
    expect(() => toErrorMessage(circular)).not.toThrow();
    expect(typeof toErrorMessage(circular)).toBe("string");

    const throwingToString = {
      toString() {
        throw new Error("nope");
      },
    };
    expect(() => toErrorMessage(throwingToString)).not.toThrow();
    expect(typeof toErrorMessage(throwingToString)).toBe("string");
  });

  it("#16: a null-prototype transport rejection still renders a visible entry and a wrapped Error", async () => {
    const rejection = Object.assign(Object.create(null) as Record<string, unknown>, {
      status: 502,
      statusText: "Bad Gateway",
      headers: {},
      body: { token: HTTP_CANARY },
      message: `bad gateway ${HTTP_CANARY}`,
    });
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(rejection);

    const caught = await catchHttp({ url: "https://api.example.test/nullproto", method: "GET" });

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBe(rejection);
    const message = (caught as Error).message;
    expect(message).toContain("cy.http request failed");
    expect(message).toContain("status 502");
    expect(message).not.toContain(HTTP_CANARY);
    expect(apiCallsStore).toHaveLength(1);
    const entry = apiCallsStore[0] as Record<string, any>;
    expect(typeof entry.error).toBe("string");
    expect(entry.error).toContain(HTTP_CANARY);
  });

  it("#16: a null-prototype db:query rejection still wraps (postgres code) and keeps the panel detail", async () => {
    const rejection = Object.assign(Object.create(null) as Record<string, unknown>, {
      message: `unique violation ${ROW_CANARY}`,
      code: "23505",
    });
    mockDbTasks({ queryError: rejection });

    const caught = await catchQuery("SELECT 1");

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(
      "cy.query failed: db:query rejected (postgres 23505) — connectionId localhost:5432/test_db",
    );
    expect((caught as Error).message).not.toContain(ROW_CANARY);
    const entry = dbQueriesStore[0] as Record<string, any>;
    expect(typeof entry.error).toBe("string");
    expect(entry.error).toContain(ROW_CANARY);
  });
});

// ===========================================================================
// #4 — el objeto `window` del AUT sólo puede llevar proyecciones redactadas:
// el store crudo sigue vivo en el ámbito del spec (aserciones de usuario sobre
// valores crudos intactas), pero nunca se publica en la ventana de la app.
// ===========================================================================
describe("#4 — AUT window sólo recibe proyecciones redactadas", () => {
  const SECRET = "CANARY_WINDOW_9a1b";
  let apiCallsStore: unknown[];
  let dbQueriesStore: unknown[];
  let clearApiStore: () => void;
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    apiCallsStore = stores.apiCalls as unknown[];
    dbQueriesStore = stores.dbQueries as unknown[];
    clearApiStore = stores.clearApiCalls;
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearApiStore();
    clearDbStore();
  });

  function windowApiHistory(): unknown[] {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { apiCalls: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.["test-1"]?.apiCalls ?? [];
  }

  function windowDbHistory(): unknown[] {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { dbQueries: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.["test-1"]?.dbQueries ?? [];
  }

  it("cy.http: la ventana del AUT no expone credenciales; el store crudo del spec sí", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: { authorization: `Bearer ${SECRET}` },
      body: { token: SECRET },
      cookies: [],
    });

    await (capturedCommands["http"] as (options: unknown) => Promise<unknown>)({
      url: `https://api.example.test/users?token=${SECRET}`,
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
      body: { password: SECRET },
    });

    // El objeto de la AUT sólo lleva la proyección: ningún valor crudo.
    expect(JSON.stringify(windowApiHistory().at(-1))).not.toContain(SECRET);
    // El store crudo del spec conserva los valores para las aserciones del usuario.
    const raw = getTestStore().apiCalls.at(-1) as unknown as Record<string, any>;
    expect(raw.request.body).toEqual({ password: SECRET });
    expect(raw.request.headers).toEqual({ authorization: `Bearer ${SECRET}` });
    expect(raw.response.body).toEqual({ token: SECRET });
    expect(JSON.stringify(raw)).toContain(SECRET);
    // El store reactivo del panel también es ámbito de spec (no es `window`).
    expect(JSON.stringify(apiCallsStore.at(-1))).toContain(SECRET);
  });

  it("cy.query: la ventana del AUT no expone SQL, bind values ni filas crudas", async () => {
    const task = vi.fn((taskName: string) => {
      if (taskName !== "db:query") throw new Error(`Unexpected task: ${taskName}`);
      return chainable(Promise.resolve({ rows: [{ token: SECRET }], rowCount: 1 }));
    });
    (globalThis.cy as unknown as Record<string, unknown>).task = task;

    await (capturedCommands["query"] as (...args: unknown[]) => Promise<unknown>)(
      `SELECT '${SECRET}'`,
      [SECRET],
    );

    expect(JSON.stringify(windowDbHistory().at(-1))).not.toContain(SECRET);
    expect(JSON.stringify(dbQueriesStore.at(-1))).toContain(SECRET);
    const raw = getTestStore().dbQueries.at(-1) as unknown as Record<string, any>;
    expect(raw.query).toBe(`SELECT '${SECRET}'`);
    expect(raw.result).toEqual([{ token: SECRET }]);
  });

  it("el historial de fallos tampoco expone el message crudo en la ventana del AUT", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockRejectedValue(new Error(`connect failed for token=${SECRET}`));

    await expect(
      (capturedCommands["http"] as (options: unknown) => Promise<unknown>)({
        url: "https://api.example.test/fail",
        method: "GET",
      }),
    ).rejects.toThrow("cy.http request failed");

    expect(JSON.stringify(windowApiHistory().at(-1))).not.toContain(SECRET);
    const raw = getTestStore().apiCalls.at(-1) as unknown as Record<string, any>;
    expect(raw.error).toContain(SECRET);
  });

  it("el opt-out `redact: false` no publica credenciales crudas en la ventana del AUT", async () => {
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: { authorization: `Bearer ${SECRET}` },
      body: { token: SECRET },
      cookies: [],
    });

    await (capturedCommands["http"] as (options: unknown) => Promise<unknown>)({
      url: `https://api.example.test/opt-out?token=${SECRET}`,
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
      body: { password: SECRET },
      redact: false,
    });

    // El override cubre logs y paneles (ámbito del spec), no el global de la AUT.
    expect(JSON.stringify(windowApiHistory().at(-1))).not.toContain(SECRET);
    const raw = getTestStore().apiCalls.at(-1) as unknown as Record<string, any>;
    expect(raw.request.body).toEqual({ password: SECRET });
  });
});

// ===========================================================================
// S12 — Cypress reusa el id del runnable en reintentos: el test store crudo y
// la proyección de `window` deben arrancar limpios en cada intento.
// ===========================================================================
describe("S12 — test-store se resetea en retries y en beforeEach", () => {
  let apiCallsStore: unknown[];
  let dbQueriesStore: unknown[];
  let addApiStore: (call: ApiCall) => void;
  let addDbStore: (query: DbQuery) => void;
  let clearApiStore: () => void;
  let clearDbStore: () => void;

  beforeAll(async () => {
    await import("./index");
    const stores = await import("./lib/stores.svelte");
    apiCallsStore = stores.apiCalls as unknown[];
    dbQueriesStore = stores.dbQueries as unknown[];
    addApiStore = stores.addApiCall;
    addDbStore = stores.addDbQuery;
    clearApiStore = stores.clearApiCalls;
    clearDbStore = stores.clearDbQueries;
  });

  beforeEach(() => {
    clearApiStore();
    clearDbStore();
    delete (window as unknown as { __cypress_backend_tool__?: Record<string, unknown> })
      .__cypress_backend_tool__;
    setRunnable("test-s12-default", 0);
  });

  function setRunnable(id: string, retry?: number): void {
    const runnable = retry === undefined ? { id } : { id, _currentRetry: retry };
    cyStateMock.mockImplementation((key: string) => {
      if (key === "window") return window;
      if (key === "document") return document;
      if (key === "runnable") return runnable;
      return undefined;
    });
  }

  function apiCall(id: string): ApiCall {
    return {
      id,
      request: { url: "https://api.example.test/s12", method: "GET" },
      response: {
        status: 200,
        statusText: "OK",
        headers: {},
        body: { ok: true },
        duration: 1,
        size: 10,
        cookies: [],
      },
      timestamp: Date.now(),
    } as ApiCall;
  }

  function dbQuery(id: string): DbQuery {
    return {
      id,
      connectionId: "conn-s12",
      query: `SELECT '${id}'`,
      result: [{ id }],
      duration: 1,
      timestamp: Date.now(),
    };
  }

  function windowBucket(testId: string): { apiCalls: unknown[]; dbQueries: unknown[] } | undefined {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { apiCalls: unknown[]; dbQueries: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.[testId];
  }

  it("S12: un retry con el mismo id y _currentRetry incrementado arranca crudo y proyección vacíos", () => {
    setRunnable("s12-retry", 0);
    recordApiCall(apiCall("call-attempt-0"));
    recordDbQuery(dbQuery("query-attempt-0"));
    expect(getTestStore().apiCalls).toHaveLength(1);
    expect(getTestStore().dbQueries).toHaveLength(1);
    expect(windowBucket("s12-retry")?.apiCalls).toHaveLength(1);
    expect(windowBucket("s12-retry")?.dbQueries).toHaveLength(1);

    setRunnable("s12-retry", 1);
    expect(getTestStore().apiCalls).toEqual([]);
    expect(getTestStore().dbQueries).toEqual([]);
    expect(windowBucket("s12-retry")?.apiCalls ?? []).toEqual([]);
    expect(windowBucket("s12-retry")?.dbQueries ?? []).toEqual([]);

    recordApiCall(apiCall("call-attempt-1"));
    recordDbQuery(dbQuery("query-attempt-1"));
    expect(getTestStore().apiCalls).toHaveLength(1);
    expect(getTestStore().apiCalls[0]?.id).toBe("call-attempt-1");
    expect(getTestStore().dbQueries).toHaveLength(1);
    expect(getTestStore().dbQueries[0]?.id).toBe("query-attempt-1");
    expect(windowBucket("s12-retry")?.apiCalls).toHaveLength(1);
    expect(windowBucket("s12-retry")?.dbQueries).toHaveLength(1);
  });

  it("S12: sin retry el mismo id conserva el historial (comportamiento por defecto)", () => {
    setRunnable("s12-same");
    recordApiCall(apiCall("same-a"));
    recordApiCall(apiCall("same-b"));
    expect(getTestStore().apiCalls).toHaveLength(2);
    expect(windowBucket("s12-same")?.apiCalls).toHaveLength(2);

    setRunnable("s12-same", 0);
    expect(getTestStore().apiCalls).toHaveLength(2);
    expect(windowBucket("s12-same")?.apiCalls).toHaveLength(2);
  });

  it("S12: un cambio de id sin retry sigue reiniciando el store crudo", () => {
    setRunnable("s12-a", 0);
    recordApiCall(apiCall("id-a"));
    expect(getTestStore().apiCalls).toHaveLength(1);

    setRunnable("s12-b", 0);
    expect(getTestStore().apiCalls).toEqual([]);
    expect(getTestStore().dbQueries).toEqual([]);
    recordApiCall(apiCall("id-b"));
    expect(getTestStore().apiCalls).toHaveLength(1);
    expect(getTestStore().apiCalls[0]?.id).toBe("id-b");
    expect(windowBucket("s12-b")?.apiCalls).toHaveLength(1);
  });

  it("S12: el cleanup de beforeEach reinicia el test store y su proyección junto con los stores de UI", async () => {
    const hooks = (await import("./support/hooks")) as unknown as Record<string, unknown>;
    const cleanup = hooks.runBeforeEachCleanup;
    expect(typeof cleanup).toBe("function");

    setRunnable("s12-hook", 0);
    addApiStore(apiCall("ui-call"));
    addDbStore(dbQuery("ui-query"));
    recordApiCall(apiCall("raw-call"));
    recordDbQuery(dbQuery("raw-query"));
    expect(apiCallsStore).toHaveLength(1);
    expect(dbQueriesStore).toHaveLength(1);
    expect(getTestStore().apiCalls).toHaveLength(1);
    expect(getTestStore().dbQueries).toHaveLength(1);
    expect(windowBucket("s12-hook")?.apiCalls).toHaveLength(1);
    expect(windowBucket("s12-hook")?.dbQueries).toHaveLength(1);

    (cleanup as () => void)();

    expect(apiCallsStore).toHaveLength(0);
    expect(dbQueriesStore).toHaveLength(0);
    expect(getTestStore().apiCalls).toEqual([]);
    expect(getTestStore().dbQueries).toEqual([]);
    expect(windowBucket("s12-hook")?.apiCalls ?? []).toEqual([]);
    expect(windowBucket("s12-hook")?.dbQueries ?? []).toEqual([]);
  });
});

// ===========================================================================
// S17 — llamadas solapadas cy.http()/cy.query(): cada comando conserva su
// propio estado (respuesta/consulta, store, proyección) y el DOM respeta el
// orden de llamada aunque las promesas resuelvan en orden inverso.
// ===========================================================================
describe("S17 — concurrencia y orden de cy.http()/cy.query()", () => {
  let stores: typeof import("./lib/stores.svelte");

  type RequestResult = {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: unknown;
  };

  type TaskResult = { rows: unknown[]; rowCount: number };

  type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

  function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  function windowBucket(): { apiCalls: unknown[]; dbQueries: unknown[] } {
    const win = window as unknown as {
      __cypress_backend_tool__?: Record<string, { apiCalls: unknown[]; dbQueries: unknown[] }>;
    };
    return win.__cypress_backend_tool__?.["test-1"] ?? { apiCalls: [], dbQueries: [] };
  }

  function entryIdsInDom(): string[] {
    return Array.from(document.querySelectorAll("#cabt-scroll-area [id^='cabt-entry-']")).map(
      (el) => el.id.replace("cabt-entry-", ""),
    );
  }

  beforeAll(async () => {
    await import("./index");
    stores = await import("./lib/stores.svelte");
  });

  beforeEach(() => {
    stores.clearApiCalls();
    stores.clearDbQueries();
    resetTestStore();
    delete (window as unknown as { __cypress_backend_tool__?: Record<string, unknown> })
      .__cypress_backend_tool__;
  });

  it("S17: cy.http() lento + cy.query() rápido resueltos en orden inverso no mezclan estado", async () => {
    const request = deferred<RequestResult>();
    const task = deferred<TaskResult>();
    (globalThis.cy as unknown as Record<string, unknown>).request = vi.fn(() => request.promise);
    (globalThis.cy as unknown as Record<string, unknown>).task = vi.fn(() => task.promise);

    const httpHandler = capturedCommands["http"] as (
      options: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    const queryHandler = capturedCommands["query"] as (
      query: string,
      connectionOptions?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;

    const httpPromise = httpHandler({
      url: "https://overlap.example.test/slow?token=HTTP_SECRET",
      method: "POST",
      headers: { authorization: "Bearer HTTP_SECRET" },
      body: { password: "HTTP_SECRET" },
    });
    const queryPromise = queryHandler("SELECT 'QUERY_SECRET' AS secret", {
      host: "overlap-db.example.test",
      port: 5544,
      database: "overlap_db",
    });

    // La query (rápida) resuelve antes que el HTTP (lento).
    task.resolve({ rows: [{ source: "query", secret: "QUERY_SECRET" }], rowCount: 1 });
    const queryResult = await queryPromise;
    expect(queryResult["rows"]).toEqual([{ source: "query", secret: "QUERY_SECRET" }]);
    expect(stores.dbQueries).toHaveLength(1);
    expect(stores.apiCalls).toHaveLength(0);

    request.resolve({
      status: 201,
      statusText: "Created",
      headers: { "content-type": "application/json" },
      body: { source: "http", password: "HTTP_SECRET" },
    });
    const httpResult = await httpPromise;
    expect(httpResult["status"]).toBe(201);
    expect(httpResult["body"]).toEqual({ source: "http", password: "HTTP_SECRET" });

    expect(stores.apiCalls).toHaveLength(1);
    expect(stores.dbQueries).toHaveLength(1);
    const apiEntry = stores.apiCalls[0];
    const dbEntry = stores.dbQueries[0];
    expect(apiEntry).toBeDefined();
    expect(dbEntry).toBeDefined();
    if (!apiEntry || !dbEntry) return;

    expect(apiEntry.request.url).toBe("https://overlap.example.test/slow?token=HTTP_SECRET");
    expect(apiEntry.response?.body).toEqual({ source: "http", password: "HTTP_SECRET" });
    expect(dbEntry.query).toBe("SELECT 'QUERY_SECRET' AS secret");
    expect(dbEntry.result).toEqual([{ source: "query", secret: "QUERY_SECRET" }]);
    expect(dbEntry.connectionId).toBe("overlap-db.example.test:5544/overlap_db");
    expect(JSON.stringify(apiEntry)).not.toContain("QUERY_SECRET");
    expect(JSON.stringify(dbEntry)).not.toContain("HTTP_SECRET");

    // El orden visual sigue el orden de llamada (http, query), no el de resolución.
    expect(entryIdsInDom()).toEqual([apiEntry.id, dbEntry.id]);

    // Proyección de la ventana AUT aislada por tipo y redactada.
    const bucket = windowBucket();
    expect(bucket.apiCalls).toHaveLength(1);
    expect(bucket.dbQueries).toHaveLength(1);
    expect(JSON.stringify(bucket)).not.toContain("HTTP_SECRET");
    expect(JSON.stringify(bucket)).not.toContain("QUERY_SECRET");
  });

  it("S17: múltiples cy.http()/cy.query() solapados preservan orden de llamada y datos propios", async () => {
    const req1 = deferred<RequestResult>();
    const req2 = deferred<RequestResult>();
    const task = deferred<TaskResult>();
    (globalThis.cy as unknown as Record<string, unknown>).request = vi
      .fn()
      .mockImplementationOnce(() => req1.promise)
      .mockImplementationOnce(() => req2.promise);
    (globalThis.cy as unknown as Record<string, unknown>).task = vi.fn(() => task.promise);

    const httpHandler = capturedCommands["http"] as (
      options: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    const queryHandler = capturedCommands["query"] as (
      query: string,
      connectionOptions?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;

    const http1Promise = httpHandler({
      url: "https://overlap.example.test/first",
      method: "PUT",
      body: { password: "HTTP_ONE" },
    });
    const queryPromise = queryHandler("SELECT 'QUERY_SECRET' AS source", {
      host: "db.example.test",
      port: 5432,
      database: "ordered_db",
    });
    const http2Promise = httpHandler({
      url: "https://overlap.example.test/second",
      method: "DELETE",
      headers: { authorization: "Bearer HTTP_TWO" },
    });

    // Resolución invertida: query, luego http2, luego http1.
    task.resolve({ rows: [{ source: "query", secret: "QUERY_SECRET" }], rowCount: 1 });
    await queryPromise;
    req2.resolve({ status: 200, statusText: "OK", headers: {}, body: { source: "http2" } });
    await http2Promise;
    req1.resolve({ status: 200, statusText: "OK", headers: {}, body: { source: "http1" } });
    await http1Promise;

    expect(stores.apiCalls).toHaveLength(2);
    expect(stores.dbQueries).toHaveLength(1);
    const dbEntry = stores.dbQueries[0];
    expect(dbEntry).toBeDefined();
    if (!dbEntry) return;
    const first = stores.apiCalls.find((entry) => entry.request.url.endsWith("/first"));
    const second = stores.apiCalls.find((entry) => entry.request.url.endsWith("/second"));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) return;

    expect(first.response?.body).toEqual({ source: "http1" });
    expect(second.response?.body).toEqual({ source: "http2" });
    expect(dbEntry.query).toBe("SELECT 'QUERY_SECRET' AS source");
    expect(dbEntry.result).toEqual([{ source: "query", secret: "QUERY_SECRET" }]);
    expect(JSON.stringify(first)).not.toContain("HTTP_TWO");
    expect(JSON.stringify(second)).not.toContain("HTTP_ONE");
    expect(JSON.stringify(dbEntry)).not.toContain("HTTP_");

    // Orden visual = orden de llamada: http1, query, http2 (aunque completaron al revés).
    expect(entryIdsInDom()).toEqual([first.id, dbEntry.id, second.id]);

    const bucket = windowBucket();
    expect(bucket.apiCalls).toHaveLength(2);
    expect(bucket.dbQueries).toHaveLength(1);
    expect(JSON.stringify(bucket)).not.toContain("HTTP_ONE");
    expect(JSON.stringify(bucket)).not.toContain("HTTP_TWO");
    expect(JSON.stringify(bucket)).not.toContain("QUERY_SECRET");
  });
});
