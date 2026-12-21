import { dbConnectionsGlobal } from "$lib/stores.svelte";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { extractQueryType, extractTables, parseDatabase } from "./sql-table-parser";

// SQL-PARSE-01: Resolución de base de datos
describe("SQL-PARSE-01: parseDatabase — resolución de base de datos", () => {
  beforeEach(() => {
    dbConnectionsGlobal.length = 0;
  });

  it("SQL-PARSE-01: conexión conocida retorna el nombre de la base de datos desde connectionId", () => {
    dbConnectionsGlobal.push({
      id: "c1",
      name: "test",
      host: "localhost",
      port: 5432,
      database: "neondb",
      user: "postgres",
      password: "",
    });
    expect(parseDatabase("c1")).toBe("neondb");
  });

  it("SQL-PARSE-01: id desconocido retorna guion largo", () => {
    dbConnectionsGlobal.push({
      id: "c1",
      name: "test",
      host: "localhost",
      port: 5432,
      database: "neondb",
      user: "postgres",
      password: "",
    });
    expect(parseDatabase("unknown-id")).toBe("—");
  });

  it("SQL-PARSE-01: id vacío retorna guion largo", () => {
    dbConnectionsGlobal.push({
      id: "c1",
      name: "test",
      host: "localhost",
      port: 5432,
      database: "neondb",
      user: "postgres",
      password: "",
    });
    expect(parseDatabase("")).toBe("—");
    expect(parseDatabase(undefined)).toBe("—");
  });
});

// SQL-PARSE-02: Extracción de tablas
describe("SQL-PARSE-02: extractTables — extracción de tablas", () => {
  it("SQL-PARSE-02: tabla única", () => {
    expect(extractTables("SELECT * FROM users")).toEqual(["users"]);
  });

  it("SQL-PARSE-02: múltiples tablas con esquema y comillas dobles", () => {
    expect(
      extractTables('SELECT * FROM public."users" JOIN posts ON posts.user_id=users.id'),
    ).toEqual(["users", "posts"]);
  });

  it("SQL-PARSE-02: elimina el esquema y normaliza identificadores entrecomillados con corchetes y acentos graves", () => {
    expect(extractTables('SELECT * FROM "public".users')).toEqual(["users"]);
    expect(extractTables("SELECT * FROM `my-table`")).toEqual(["my-table"]);
    expect(extractTables("SELECT * FROM [orders]")).toEqual(["orders"]);
  });

  it("SQL-PARSE-02: ignora CTEs", () => {
    expect(extractTables("WITH cte AS (SELECT * FROM t1) SELECT * FROM users")).toEqual(["users"]);
  });

  it("SQL-PARSE-02: ignora comentarios y cadenas de texto", () => {
    const sql = `SELECT * FROM users -- FROM fake
      /* JOIN fake */
      WHERE name = 'FROM fake'`;
    expect(extractTables(sql)).toEqual(["users"]);
  });

  it("SQL-PARSE-02: sentencia INSERT INTO extrae tabla destino", () => {
    expect(extractTables("INSERT INTO orders VALUES (1)")).toEqual(["orders"]);
  });

  it("SQL-PARSE-02: sentencia UPDATE extrae tabla destino", () => {
    expect(extractTables("UPDATE orders SET x=1")).toEqual(["orders"]);
  });

  it("SQL-PARSE-02: string con '--' conserva tablas y tipo de consulta", () => {
    const selectSql = "SELECT '--' AS marker FROM users";
    expect(extractTables(selectSql)).toEqual(["users"]);
    expect(extractQueryType(selectSql)).toBe("SELECT");

    const deleteSql = "WITH x AS (SELECT '--' FROM t) DELETE FROM users";
    expect(extractTables(deleteSql)).toEqual(["users"]);
    expect(extractQueryType(deleteSql)).toBe("DELETE");
  });

  it("SQL-PARSE-02: string con '' escapado y '--' conserva la tabla", () => {
    expect(extractTables("SELECT 'it''s -- ok' AS note FROM users")).toEqual(["users"]);
  });

  it("SQL-PARSE-02: string con '/*' conserva tablas y tipo de consulta", () => {
    const selectSql = "SELECT '/*' AS marker FROM users /* real */";
    expect(extractTables(selectSql)).toEqual(["users"]);
    expect(extractQueryType(selectSql)).toBe("SELECT");

    const deleteSql = "WITH x AS (SELECT '/*' FROM t) DELETE FROM users /* real */";
    expect(extractTables(deleteSql)).toEqual(["users"]);
    expect(extractQueryType(deleteSql)).toBe("DELETE");
  });

  it("SQL-PARSE-02: identificador entrecomillado con '--' no se trunca como comentario", () => {
    expect(extractTables('SELECT * FROM "t--x"')).toEqual(["t--x"]);
    expect(extractQueryType('SELECT * FROM "t--x"')).toBe("SELECT");
  });

  it("SQL-PARSE-02: ignora strings dollar-quoted con FROM falso y comentarios", () => {
    expect(extractTables("SELECT $$FROM fake$$ AS body FROM users")).toEqual(["users"]);
    expect(extractTables("SELECT $tag$FROM fake -- no comment$tag$ FROM users")).toEqual(["users"]);
  });

  it("SQL-PARSE-02: ignora CTE con RECURSIVE", () => {
    const sql =
      "WITH RECURSIVE tree AS (SELECT id FROM nodes UNION ALL SELECT n.id FROM nodes n JOIN tree t ON n.parent_id = t.id) SELECT * FROM tree_result";
    expect(extractTables(sql)).toEqual(["tree_result"]);
    expect(extractQueryType(sql)).toBe("SELECT");
  });

  it("SQL-PARSE-02: ignora CTE con lista de columnas", () => {
    const sql = "WITH cte(a, b) AS (SELECT x, y FROM t1) SELECT * FROM users";
    expect(extractTables(sql)).toEqual(["users"]);
    expect(extractQueryType(sql)).toBe("SELECT");
  });

  it("SQL-PARSE-02: ignora CTE con paréntesis anidados y subconsultas", () => {
    const sql =
      "WITH cte AS (SELECT * FROM t1 WHERE id IN (SELECT id FROM t2) AND EXISTS (SELECT 1 FROM t3)) SELECT * FROM users";
    expect(extractTables(sql)).toEqual(["users"]);
    expect(extractQueryType(sql)).toBe("SELECT");
  });

  it("SQL-PARSE-02: ignora múltiples CTEs con columnas y anidamiento", () => {
    const sql =
      "WITH RECURSIVE a(x) AS (SELECT 1), b AS (SELECT * FROM a WHERE x IN (SELECT x FROM t2)) SELECT * FROM users";
    expect(extractTables(sql)).toEqual(["users"]);
    expect(extractQueryType(sql)).toBe("SELECT");
  });

  it("SQL-PARSE-02: elimina tablas duplicadas manteniendo orden", () => {
    expect(extractTables("SELECT * FROM users JOIN users ON users.id=users.id")).toEqual(["users"]);
  });

  it("SQL-PARSE-02: retorna vacío cuando no hay tablas extraíbles", () => {
    expect(extractTables("SELECT 1")).toEqual([]);
  });
});

// SQL-PARSE-03: Extracción del tipo de consulta
describe("SQL-PARSE-03: extractQueryType — extracción del tipo de consulta", () => {
  it("SQL-PARSE-03: SELECT insensible a mayúsculas con espacios iniciales", () => {
    expect(extractQueryType("  select * from users")).toBe("SELECT");
  });

  it("SQL-PARSE-03: sentencia INSERT retorna INSERT", () => {
    expect(extractQueryType("INSERT INTO users VALUES (1)")).toBe("INSERT");
  });

  it("SQL-PARSE-03: UNKNOWN para consulta vacía o sin tipo", () => {
    expect(extractQueryType("")).toBe("UNKNOWN");
  });

  it("SQL-PARSE-03: TRUNCATE retorna TRUNCATE", () => {
    expect(extractQueryType("TRUNCATE users")).toBe("TRUNCATE");
  });

  it("SQL-PARSE-03: MERGE retorna MERGE", () => {
    expect(
      extractQueryType("MERGE INTO users USING src ON users.id = src.id WHEN MATCHED THEN UPDATE"),
    ).toBe("MERGE");
  });

  it("SQL-PARSE-03: CALL retorna CALL", () => {
    expect(extractQueryType("CALL refresh_view()")).toBe("CALL");
  });

  it("SQL-PARSE-03: WITH ... TRUNCATE resuelve tras el CTE", () => {
    expect(extractQueryType("WITH x AS (SELECT 1) TRUNCATE users")).toBe("TRUNCATE");
  });

  it("SQL-PARSE-03: WITH RECURSIVE resuelve el tipo tras el CTE", () => {
    expect(extractQueryType("WITH RECURSIVE x AS (SELECT 1) UPDATE users SET x = 1")).toBe(
      "UPDATE",
    );
  });
});
