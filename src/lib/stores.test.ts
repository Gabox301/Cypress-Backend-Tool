import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  MAX_STORE_ENTRIES,
  addApiCall,
  addDbConnection,
  addDbQuery,
  apiCalls,
  clearApiCalls,
  clearDbQueries,
  dbConnectionsGlobal,
  dbQueries,
  pushCapped,
  removeDbConnection,
  updateDbConnection,
} from "./stores.svelte";
import type { ApiCall, ApiRequest, ApiResponse, DbConnection, DbQuery } from "./types";

function makeApiCall(overrides: Partial<ApiCall> = {}): ApiCall {
  return {
    id: "call-1",
    request: { url: "/test", method: "GET" } as ApiRequest,
    response: {
      status: 200,
      statusText: "OK",
      headers: {},
      body: {},
      duration: 10,
      size: 100,
    } as ApiResponse,
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeDbQuery(overrides: Partial<DbQuery> = {}): DbQuery {
  return {
    id: "q-1",
    connectionId: "conn-1",
    query: "SELECT 1",
    result: [{ col: 1 }],
    error: undefined,
    duration: 5,
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeDbConnection(overrides: Partial<DbConnection> = {}): DbConnection {
  return {
    id: "conn-1",
    name: "Test DB",
    host: "localhost",
    port: 5432,
    database: "test_db",
    user: "postgres",
    password: "secret",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Helper: reinicia todos los arrays reactivos de los stores antes de cada test
// ---------------------------------------------------------------------------
function resetStores(): void {
  apiCalls.length = 0;
  dbQueries.length = 0;
  dbConnectionsGlobal.length = 0;
}

function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`Expected item at index ${index}`);
  return item;
}

describe("addApiCall", () => {
  beforeEach(() => resetStores());

  it("agrega una llamada a un arreglo vacío", () => {
    const call = makeApiCall();
    addApiCall(call);
    expect(apiCalls).toHaveLength(1);
    expect(at(apiCalls, 0).id).toBe("call-1");
  });

  it("mantiene el orden de inserción con múltiples llamadas", () => {
    const call1 = makeApiCall({ id: "first", timestamp: 100 });
    const call2 = makeApiCall({ id: "second", timestamp: 200 });
    const call3 = makeApiCall({ id: "third", timestamp: 300 });
    addApiCall(call1);
    addApiCall(call2);
    addApiCall(call3);
    expect(apiCalls).toHaveLength(3);
    expect(at(apiCalls, 0).id).toBe("first");
    expect(at(apiCalls, 1).id).toBe("second");
    expect(at(apiCalls, 2).id).toBe("third");
  });

  it("almacena el objeto ApiCall completo", () => {
    const call = makeApiCall({
      id: "full-call",
      request: { url: "/api/users", method: "POST" } as ApiRequest,
      response: {
        status: 201,
        statusText: "Created",
        headers: {},
        body: { id: 1 },
        duration: 45,
        size: 256,
      } as ApiResponse,
      timestamp: 1700000000000,
    });
    addApiCall(call);
    expect(at(apiCalls, 0).request.url).toBe("/api/users");
    expect(at(apiCalls, 0).request.method).toBe("POST");
    expect(at(apiCalls, 0).response?.status).toBe(201);
  });
});

describe("addDbQuery", () => {
  beforeEach(() => resetStores());

  it("agrega una consulta a un arreglo vacío", () => {
    const query = makeDbQuery();
    addDbQuery(query);
    expect(dbQueries).toHaveLength(1);
    expect(at(dbQueries, 0).id).toBe("q-1");
  });

  it("almacena correctamente todos los campos de DbQuery", () => {
    const query = makeDbQuery({
      id: "sql-42",
      connectionId: "pg-main",
      query: "SELECT * FROM users WHERE active = true",
      result: [
        { id: 1, name: "Alice" },
        { id: 2, name: "Bob" },
      ],
      duration: 23,
      timestamp: 1700000000000,
    });
    addDbQuery(query);
    expect(at(dbQueries, 0).connectionId).toBe("pg-main");
    expect(at(dbQueries, 0).query).toContain("SELECT * FROM users");
    expect(at(dbQueries, 0).result).toHaveLength(2);
    expect(at(dbQueries, 0).duration).toBe(23);
  });

  it("mantiene el orden con múltiples inserciones", () => {
    addDbQuery(makeDbQuery({ id: "a", timestamp: 1 }));
    addDbQuery(makeDbQuery({ id: "b", timestamp: 2 }));
    expect(at(dbQueries, 0).id).toBe("a");
    expect(at(dbQueries, 1).id).toBe("b");
  });
});

describe("removeDbConnection", () => {
  beforeEach(() => resetStores());

  it("elimina una conexión existente por id", () => {
    const conn = makeDbConnection({ id: "to-remove" });
    addDbConnection(conn);
    expect(dbConnectionsGlobal).toHaveLength(1);
    removeDbConnection("to-remove");
    expect(dbConnectionsGlobal).toHaveLength(0);
  });

  it("es un no-op cuando el id no existe", () => {
    const conn = makeDbConnection({ id: "keep" });
    addDbConnection(conn);
    expect(dbConnectionsGlobal).toHaveLength(1);
    removeDbConnection("nonexistent");
    expect(dbConnectionsGlobal).toHaveLength(1);
    expect(at(dbConnectionsGlobal, 0).id).toBe("keep");
  });

  it("elimina la conexión correcta cuando existen varias", () => {
    addDbConnection(makeDbConnection({ id: "a" }));
    addDbConnection(makeDbConnection({ id: "b" }));
    addDbConnection(makeDbConnection({ id: "c" }));
    expect(dbConnectionsGlobal).toHaveLength(3);
    removeDbConnection("b");
    expect(dbConnectionsGlobal).toHaveLength(2);
    expect(dbConnectionsGlobal.map((c) => c.id)).toEqual(["a", "c"]);
  });
});

describe("updateDbConnection", () => {
  beforeEach(() => resetStores());

  it("fusiona parcialmente campos en una conexión existente", () => {
    const conn = makeDbConnection({ id: "upd", name: "Old Name", host: "old-host" });
    addDbConnection(conn);
    updateDbConnection("upd", { name: "New Name", port: 9999 });
    expect(at(dbConnectionsGlobal, 0).name).toBe("New Name");
    expect(at(dbConnectionsGlobal, 0).port).toBe(9999);
    // Los campos sin cambios permanecen
    expect(at(dbConnectionsGlobal, 0).host).toBe("old-host");
    expect(at(dbConnectionsGlobal, 0).database).toBe("test_db");
  });

  it("es un no-op cuando el id no existe", () => {
    const conn = makeDbConnection({ id: "keep-me" });
    addDbConnection(conn);
    updateDbConnection("ghost", { name: "Ghost" });
    expect(dbConnectionsGlobal).toHaveLength(1);
    expect(at(dbConnectionsGlobal, 0).name).toBe("Test DB");
  });
});

describe("aislamiento de estado", () => {
  beforeEach(() => resetStores());

  it("apiCalls comienza vacío antes de cada test", () => {
    expect(apiCalls).toHaveLength(0);
  });

  it("no filtra estado entre tests — agregando en un escenario", () => {
    addApiCall(makeApiCall({ id: "iso-test" }));
    expect(apiCalls).toHaveLength(1);
    // El siguiente test corre con su propio reset de beforeEach, probando el aislamiento
  });

  it("confirmando aislamiento — apiCalls está vacío nuevamente tras el reinicio", () => {
    // Este par de tests prueba que el beforeEach del siguiente test
    // reinició exitosamente el estado del test anterior
    expect(apiCalls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Helpers de limpieza de stores
// ---------------------------------------------------------------------------

describe("clearApiCalls", () => {
  beforeEach(() => resetStores());

  it("vacía apiCalls tras agregar uno", () => {
    addApiCall(makeApiCall({ id: "to-clear" }));
    expect(apiCalls).toHaveLength(1);
    clearApiCalls();
    expect(apiCalls).toHaveLength(0);
  });

  it("es idempotente en un arreglo ya vacío", () => {
    expect(apiCalls).toHaveLength(0);
    clearApiCalls();
    expect(apiCalls).toHaveLength(0);
    // Llama una segunda vez — sigue vacío, sin errores
    clearApiCalls();
    expect(apiCalls).toHaveLength(0);
  });
});

describe("clearDbQueries", () => {
  beforeEach(() => resetStores());

  it("vacía dbQueries tras agregar uno", () => {
    addDbQuery(makeDbQuery({ id: "to-clear-db" }));
    expect(dbQueries).toHaveLength(1);
    clearDbQueries();
    expect(dbQueries).toHaveLength(0);
  });
});

describe("limpieza de ambos — arreglos independientes", () => {
  beforeEach(() => resetStores());

  it("ambas limpiezas se ejecutan en secuencia, los arreglos permanecen independientes", () => {
    addApiCall(makeApiCall({ id: "api-1" }));
    addDbQuery(makeDbQuery({ id: "db-1" }));
    clearApiCalls();
    expect(apiCalls).toHaveLength(0);
    // dbQueries intacto tras clearApiCalls
    expect(dbQueries).toHaveLength(1);
    expect(at(dbQueries, 0).id).toBe("db-1");
    clearDbQueries();
    expect(dbQueries).toHaveLength(0);
  });
});

describe("stores — cota de entradas (PH3-T5)", () => {
  beforeEach(() => {
    clearApiCalls();
    clearDbQueries();
  });

  it("addApiCall evicta las más viejas pasado el máximo", () => {
    for (let i = 0; i < MAX_STORE_ENTRIES + 5; i++) addApiCall(makeApiCall({ id: `call-${i}` }));
    expect(apiCalls).toHaveLength(MAX_STORE_ENTRIES);
    expect(at(apiCalls, 0).id).toBe("call-5");
    expect(at(apiCalls, MAX_STORE_ENTRIES - 1).id).toBe(`call-${MAX_STORE_ENTRIES + 4}`);
  });

  it("addDbQuery evicta igual", () => {
    for (let i = 0; i < MAX_STORE_ENTRIES + 3; i++) addDbQuery(makeDbQuery({ id: `q-${i}` }));
    expect(dbQueries).toHaveLength(MAX_STORE_ENTRIES);
    expect(at(dbQueries, 0).id).toBe("q-3");
  });

  it("pushCapped conserva las más nuevas en arreglos planos", () => {
    const arr: number[] = [];
    for (let i = 0; i < MAX_STORE_ENTRIES + 3; i++) pushCapped(arr, i);
    expect(arr).toHaveLength(MAX_STORE_ENTRIES);
    expect(arr[0]).toBe(3);
    expect(arr[MAX_STORE_ENTRIES - 1]).toBe(MAX_STORE_ENTRIES + 2);
  });

  it("bajo la cota no evicta", () => {
    addApiCall(makeApiCall({ id: "only" }));
    expect(apiCalls.map((c) => c.id)).toEqual(["only"]);
  });
});

describe("stores — sin estado muerto (S16)", () => {
  it("no exporta activeTab ni isLoading", async () => {
    const mod = await import("./stores.svelte");
    expect("activeTab" in mod).toBe(false);
    expect("isLoading" in mod).toBe(false);
  });
});
