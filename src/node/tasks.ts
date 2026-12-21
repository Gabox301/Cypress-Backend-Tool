/// <reference types="cypress" />

import pg from "pg";

// No cargar .env durante tests (Vitest). En runtime se intenta siempre:
// loadEnvFile no pisa variables ya presentes, así que definir DB_HOST/CYPRESS_DB_HOST
// no puede impedir que se lean USER/PASSWORD del archivo (#14).
if (!process.env.VITEST) {
  // loadEnvFile lanza ENOENT si falta .env (dotenv era silencioso): ignorar solo ese caso.
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }
}

// ============================================
// Tipos
// ============================================
export interface DbTaskConfig {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  /** Configuración SSL para pg: `true`, `false` u objeto como `{ rejectUnauthorized: false }`. */
  ssl?: boolean | Record<string, unknown>;
  /** Tiempo de espera de conexión del Pool de pg en milisegundos */
  connectionTimeoutMillis?: number;
  /** Tiempo de espera en reposo del Pool de pg en milisegundos */
  idleTimeoutMillis?: number;
  /** Timeout por query (`statement_timeout` de pg) en milisegundos; `undefined` = default 30000 (solo `0` lo desactiva) */
  statement_timeoutMillis?: number;
}

export interface DbTaskResult {
  rows: unknown[];
  rowCount: number;
}

/**
 * #5 (S3): fallo serializable de `db:query`. La tarea NUNCA rechaza: el reject
 * de una tarea Cypress no puede entregarse a un reject handler del Chainable
 * (`then(fn, options)` interpreta el segundo callback como `options` y lo
 * descarta), así que el detalle de pg se escapaba crudo y sin envolver. El
 * envelope deja el desenlace en el valor resuelto, que el browser inspecciona.
 *
 * `message` es el detalle crudo para la entrada del panel; el `Error` que lanza
 * el browser sólo lleva `code` + identificador de conexión.
 */
export interface DbQueryFailure {
  ok: false;
  /** SQLSTATE de pg (`42P01`) o `null` si el error no identifica uno. */
  code: string | null;
  message: string;
}

/** Desenlace de `db:query`: éxito o envelope de fallo (nunca un reject). */
export type DbQueryOutcome = DbTaskResult | DbQueryFailure;

/** `true` cuando el valor resuelto por la tarea es un envelope de fallo. */
export function isDbQueryFailure(value: unknown): value is DbQueryFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/** SQLSTATE de pg cuando existe; `null` cuando el error no identifica un código. */
function pgErrorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string" && code.trim() !== "") return code.trim();
  if (typeof code === "number" && Number.isFinite(code) && code !== 0) return String(code);
  return null;
}

/**
 * Proyección segura del message de pg: cruza la frontera al browser dentro del
 * envelope y sólo se usa para la entrada del panel. Nunca lanza.
 */
function pgErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    const json = JSON.stringify(err);
    if (typeof json === "string") return json;
  } catch {
    // Circular, BigInt o `toJSON` hostil: cae al literal sin detalle.
  }
  return "unknown error";
}

/** Envelope de fallo a partir del error crudo de pg. */
function dbQueryFailure(err: unknown): DbQueryFailure {
  return { ok: false, code: pgErrorCode(err), message: pgErrorMessage(err) };
}

export interface DbTaskOptions {
  /** Prefijo para los nombres de tareas registradas (valor por defecto: '') */
  defaultPrefix?: string;
  /** Prefijo de variables de entorno (valor por defecto: 'CYPRESS_DB_') */
  envPrefix?: string;
  /** Valores de respaldo cuando las variables de entorno no están definidas */
  defaults?: Partial<DbTaskConfig>;
}

/**
 * Cypress config shape accepted by the one-line setup. Only `expose` is
 * touched; every other key passes through untouched.
 */
export interface DbSetupConfig {
  expose?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A second argument carrying any of these keys is task options, not a Cypress config. */
function isDbTaskOptions(value: unknown): value is DbTaskOptions {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 0 ||
    keys.some((key) => key === "defaultPrefix" || key === "envPrefix" || key === "defaults")
  );
}

// ============================================
// setupDatabaseTasks
// ============================================
/**
 * Registers Cypress `{prefix}db:getConfig` and `{prefix}db:query` tasks
 * using a persistent `pg.Pool(max: 1)`.
 *
 * Pool connection values are resolved in this order (highest priority first):
 *   1. `{envPrefix}{KEY}` (default: `CYPRESS_DB_*`)
 *   2. `DB_{KEY}`
 *   3. `options.defaults`
 *   4. Legacy Node-side fallbacks shared with `db:query`: host `localhost`, port
 *      `5432`, database `test_db`, user `postgres`, empty password. Missing or
 *      invalid `PORT` resolves to `5432` (never `NaN`), so the Pool is the same
 *      endpoint the query handler resolves when no overrides are given.
 *
 * Pool timeouts default to connection 2000 ms, idle 10000 ms, statement 30000 ms
 * (all overridable via `defaults`).
 *
 * `db:query` resolves the same values and only falls back to a dedicated
 * `pg.Client` when a per-query override differs from the Pool:
 * host/port/database/user/password, ssl, connectionTimeoutMillis,
 * idleTimeoutMillis or statement_timeoutMillis. `db:getConfig` returns the
 * resolved `host`/`port`/`database` only; fallback credentials are never exposed.
 *
 * SSL is consumer-configurable:
 *   - `CYPRESS_DB_SSL` / `DB_SSL` as the string `"true"` => `{ rejectUnauthorized: false }`
 *     (`"false"` disables SSL; JSON such as `'{"rejectUnauthorized":false}'` is parsed).
 *   - Or `options.defaults.ssl` as a `boolean | object`.
 *   No hardcoded host checks such as `host.includes('neon.tech')` or `supabase` are used.
 *   Fail-closed: an unknown non-empty value or malformed JSON throws instead of
 *   silently connecting without TLS.
 *
 * @param on - Cypress PluginEvents from setupNodeEvents
 * @param configOrOptions - Cypress config for the one-line setup
 *   (`setupDatabaseTasks(on, config)`), or task options for the legacy
 *   pattern (`setupDatabaseTasks(on, options?)`)
 * @param maybeOptions - Task options for the three-arg form
 *   (`setupDatabaseTasks(on, config, options)`)
 *
 * One-line setup (canonical): pass the Cypress `config` through and return
 * it with the setup-time snapshot merged into `config.expose` —
 * `{dbTaskPrefix, dbHost, dbPort, dbDatabase}` — so `cy.query()` resolves
 * host/port/database synchronously without calling `db:getConfig`. The
 * resolved task prefix is a single source of truth shared by the registered
 * task names and `config.expose.dbTaskPrefix`: an explicit
 * `options.defaultPrefix` wins, then an existing string
 * `config.expose.dbTaskPrefix`, then `''`. `config.expose.dbTaskPrefix` is
 * always rewritten to that resolved prefix so it cannot disagree with the
 * registered tasks; every other existing expose key is never clobbered: only
 * absent-or-undefined entries are filled. Empty-string snapshot values are
 * falsy-but-present — still merged when the key is missing, so `cy.query` can
 * tell "setup ran, env empty" apart from "no setup".
 *
 * Legacy pattern (still supported): omit `config` and merge the returned
 * `{dbTaskPrefix}` metadata into `config.expose` yourself. Per-query
 * connectionOptions keep working either way.
 *
 * @example
 * ```ts
 * // cypress.config.ts — one line, return the config
 * import { defineConfig } from 'cypress';
 * import { setupDatabaseTasks } from 'cypress-backend-tool/tasks';
 *
 * export default defineConfig({
 *   e2e: {
 *     setupNodeEvents(on, config) {
 *       return setupDatabaseTasks(on, config);
 *     },
 *   },
 * });
 * ```
 */
export function setupDatabaseTasks(
  on: Cypress.PluginEvents,
  options?: DbTaskOptions,
): { dbTaskPrefix: string };
export function setupDatabaseTasks<C extends object>(
  on: Cypress.PluginEvents,
  config: C,
  options?: DbTaskOptions,
): C;
export function setupDatabaseTasks(
  on: Cypress.PluginEvents,
  configOrOptions?: unknown,
  maybeOptions?: DbTaskOptions,
): unknown {
  // Three-arg form: the second argument is always the config. Two-arg form:
  // options-shaped values (any of defaultPrefix/envPrefix/defaults, or {})
  // stay legacy; anything else object-like is a config.
  const asRecord =
    typeof configOrOptions === "object" && configOrOptions !== null
      ? (configOrOptions as Record<string, unknown>)
      : undefined;
  const config: Record<string, unknown> | undefined =
    maybeOptions !== undefined ? asRecord : isDbTaskOptions(configOrOptions) ? undefined : asRecord;
  const options: DbTaskOptions | undefined =
    maybeOptions ??
    (config === undefined ? (configOrOptions as DbTaskOptions | undefined) : undefined);
  const configuredExpose =
    typeof config?.expose === "object" && config.expose !== null
      ? (config.expose as Record<string, unknown>)
      : undefined;
  const exposedPrefix = configuredExpose?.dbTaskPrefix;
  const prefix =
    options?.defaultPrefix ?? (typeof exposedPrefix === "string" ? exposedPrefix : undefined) ?? "";
  const envPrefix = options?.envPrefix ?? "CYPRESS_DB_";
  /** Lee una variable en orden prefixed > DB_*; vacío/solo espacios cuenta como unset (S10). */
  const resolveEnvWithName = (key: string): { name: string; value: string } | undefined => {
    const prefixedName = `${envPrefix}${key}`;
    const prefixed = process.env[prefixedName];
    if (prefixed !== undefined && prefixed.trim() !== "") {
      return { name: prefixedName, value: prefixed };
    }
    const unprefixedName = `DB_${key}`;
    const unprefixed = process.env[unprefixedName];
    if (unprefixed !== undefined && unprefixed.trim() !== "") {
      return { name: unprefixedName, value: unprefixed };
    }
    return undefined;
  };
  const readEnv = (
    key: string,
    defaultKey: keyof DbTaskConfig = key.toLowerCase() as keyof DbTaskConfig,
  ): string => {
    const fromEnv = resolveEnvWithName(key)?.value;
    if (fromEnv !== undefined) return fromEnv;
    const fromDefaults = options?.defaults?.[defaultKey];
    if (fromDefaults != null) {
      return typeof fromDefaults === "object" ? JSON.stringify(fromDefaults) : String(fromDefaults);
    }
    return "";
  };

  /**
   * Lista de valores válidos de `{envPrefix}SSL`, citada en los errores para que un typo
   * no derive en una conexión sin TLS silenciosa (S3).
   */
  const sslAcceptedValues =
    `"require"|"verify"|"verify-full" (TLS verificado), ` +
    `"insecure"|"no-verify" (opt-in explícito sin verificación), ` +
    `"false"|"0"|"no"|"disable" (sin SSL), ` +
    `"true"|"1"|"yes" (legacy inseguro) o un objeto JSON (ej. {"ca":"..."})`;

  const readSslEnv = (): boolean | Record<string, unknown> | undefined => {
    const fromEnv = resolveEnvWithName("SSL");
    // Vacío o solo blancos = unset (S3/S10): no configura TLS por sí mismo y deja
    // aplicar `defaults.ssl` (o el respaldo DB_SSL), en vez de cortocircuitar a "sin SSL".
    if (fromEnv !== undefined) {
      const { name: envName, value: raw } = fromEnv;
      const trimmed = raw.trim();
      const lower = trimmed.toLowerCase();
      if (lower === "true" || lower === "1" || lower === "yes") {
        return { rejectUnauthorized: false };
      }
      if (lower === "false" || lower === "0" || lower === "no" || lower === "disable") {
        return false;
      }
      // Keywords seguros: verificación TLS completa (valor booleano `true` de pg).
      if (
        lower === "require" ||
        lower === "verify" ||
        lower === "verify-full" ||
        lower === "verify_full"
      ) {
        return true;
      }
      // Opt-in explícito al modo inseguro (mismo efecto que el histórico "true",
      // pero nombrando la consecuencia en vez de escondela).
      if (lower === "insecure" || lower === "no-verify" || lower === "noverify") {
        return { rejectUnauthorized: false };
      }
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          return JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          // Fail-closed (S3): un JSON malformado no puede degradar a "sin TLS" silencioso.
          // No se ecoa el valor crudo: podría arrastrar secretos al log de error.
          throw new Error(
            `[cypress-backend-tool] ${envName} contiene JSON inválido. ` +
              `Valores aceptados: ${sslAcceptedValues}.`,
          );
        }
      }
      // Fail-closed (S3): valor no reconocido -> error explícito, nunca "sin TLS" silencioso.
      // No se ecoa el valor crudo: puede ser un PEM, token o prefijo de credencial.
      throw new Error(
        `[cypress-backend-tool] ${envName} no es un valor SSL válido. ` +
          `Valores aceptados: ${sslAcceptedValues}. ` +
          `Omití la variable (o dejala vacía) para no configurar SSL.`,
      );
    }
    const fromDefaults = options?.defaults?.ssl;
    if (fromDefaults !== undefined) {
      return fromDefaults as boolean | Record<string, unknown>;
    }
    return undefined;
  };

  const readSslCa = (): string | undefined => {
    const raw = resolveEnvWithName("SSL_CA")?.value;
    if (raw === undefined) return undefined;
    // Acepta PEM con `\n` literales (típico en env vars) además de saltos reales.
    const normalized = raw.replace(/\\n/g, "\n").trim();
    return normalized === "" ? undefined : normalized;
  };

  /** `true` cuando la config desactiva la verificación del certificado (MITM posible). */
  const isInsecureSsl = (ssl: unknown): boolean =>
    typeof ssl === "object" &&
    ssl !== null &&
    (ssl as Record<string, unknown>).rejectUnauthorized === false;

  /**
   * Combina `readSslEnv()` con `readSslCa()`. Precedencia: `args.ssl` (por consulta,
   * resuelto en el handler) > env SSL > `defaults.ssl`; el CA nunca pisa un `ca`
   * ya presente y un `false` explícito (SSL desactivado) siempre gana sobre el CA.
   */
  const resolveSsl = (): boolean | Record<string, unknown> | undefined => {
    const base = readSslEnv();
    const ca = readSslCa();
    if (ca === undefined) return base;
    if (base === false) return false;
    if (base === true) return { ca };
    if (typeof base === "object" && base !== null) {
      const rec = base as Record<string, unknown>;
      return { ...rec, ca: rec.ca ?? ca };
    }
    // Solo hay CA: implica TLS verificado con CA custom (seguro por default).
    return { ca };
  };

  /** Resolución única de conexión compartida por el Pool, `db:query` y `db:getConfig` (S10). */
  const resolveBaseConnection = (): {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  } => {
    const parsedPort = parseInt(readEnv("PORT"), 10);
    return {
      host: readEnv("HOST") || "localhost",
      // #15: `NaN` cruza la frontera al browser como `null`; 5432 es el default real.
      port: Number.isNaN(parsedPort) ? 5432 : parsedPort,
      database: readEnv("NAME", "database") || "test_db",
      user: readEnv("USER") || "postgres",
      password: readEnv("PASSWORD"),
    };
  };
  const resolveTimeouts = (overrides?: {
    connectionTimeoutMillis?: number;
    idleTimeoutMillis?: number;
    statement_timeoutMillis?: number;
  }): {
    connectionTimeoutMillis: number;
    idleTimeoutMillis: number;
    statementTimeoutMillis: number;
  } => ({
    connectionTimeoutMillis:
      overrides?.connectionTimeoutMillis ?? options?.defaults?.connectionTimeoutMillis ?? 2000,
    idleTimeoutMillis:
      overrides?.idleTimeoutMillis ?? options?.defaults?.idleTimeoutMillis ?? 10_000,
    statementTimeoutMillis:
      overrides?.statement_timeoutMillis ?? options?.defaults?.statement_timeoutMillis ?? 30_000,
  });

  // El Pool y el handler resuelven el mismo endpoint/credenciales (#1): si el Pool
  // quedara con ""/NaN y el handler con localhost/5432/test_db/postgres, toda
  // consulta sin overrides caería al Client temporal y el Pool nunca se usaría.
  const {
    host: poolHost,
    port: poolPort,
    database: poolDatabase,
    user: poolUser,
    password: poolPassword,
  } = resolveBaseConnection();
  const sslValue = resolveSsl();
  if (isInsecureSsl(sslValue)) {
    // Aviso una vez por setup (no por query): el histórico `"true"` sigue funcionando
    // por compatibilidad como alias legacy de `insecure`, pero desactiva la
    // verificación del certificado (posible MITM). Camino seguro por default:
    // `require`/`verify` + CA (`*_SSL_CA` o `ssl: { ca }`).
    console.warn(
      `[cypress-backend-tool] ${envPrefix}SSL desactiva la verificación TLS ` +
        `({ rejectUnauthorized: false }): posible MITM — modo legacy. ` +
        `Preferí ${envPrefix}SSL=require con ${envPrefix}SSL_CA (verificado), ` +
        `o declaralo explícito con ${envPrefix}SSL=insecure si lo asumís.`,
    );
  }
  const {
    connectionTimeoutMillis: poolConnectionTimeout,
    idleTimeoutMillis: poolIdleTimeout,
    statementTimeoutMillis: poolStatementTimeout,
  } = resolveTimeouts();
  const pool = new pg.Pool({
    max: 1,
    host: poolHost,
    port: poolPort,
    database: poolDatabase,
    user: poolUser,
    password: poolPassword,
    connectionTimeoutMillis: poolConnectionTimeout,
    idleTimeoutMillis: poolIdleTimeout,
    ...(poolStatementTimeout !== undefined ? { statement_timeout: poolStatementTimeout } : {}),
    ...(sslValue !== undefined ? { ssl: sslValue } : {}),
  });
  // Lifecycle (PH3-T2): un error idle del Pool emite 'error' y, sin listener,
  // tumba el proceso Node de Cypress. Se loguea y se sigue (best-effort).
  // Sin hooks de salida: la muerte del proceso cierra TCP limpio (FIN) y los
  // hooks en proceso ajeno (Cypress) no son testeables ni confiables.
  pool.on("error", (err: unknown) => {
    console.error(
      "[cypress-backend-tool] db pool idle error (continuing):",
      err instanceof Error ? err.message : err,
    );
  });
  on("task", {
    [`${prefix}db:getConfig`]: (): Pick<DbTaskConfig, "host" | "port" | "database"> => {
      const { host, port, database } = resolveBaseConnection();
      return { host, port, database };
    },
    [`${prefix}db:query`]: async (args: {
      query: string;
      values?: unknown[];
      host?: string;
      port?: number;
      database?: string;
      user?: string;
      password?: string;
      ssl?: boolean | Record<string, unknown>;
      connectionTimeoutMillis?: number;
      idleTimeoutMillis?: number;
      statement_timeoutMillis?: number;
    }): Promise<DbQueryOutcome> => {
      // #5 (S4): la validación de args y la resolución de la conexión viven dentro
      // del try: un args undefined/null o un env SSL roto (p.ej. si cambió después
      // del setup) no pueden romper el contrato "nunca rechaza": siempre envelope.
      try {
        if (args === null || typeof args !== "object" || typeof args.query !== "string") {
          return dbQueryFailure(new Error('db:query requiere un objeto con "query" (string).'));
        }
        const baseConnection = resolveBaseConnection();
        const host = args.host || baseConnection.host;
        const port = args.port || baseConnection.port;
        const database = args.database || baseConnection.database;
        const user = args.user || baseConnection.user;
        const password = args.password ?? baseConnection.password;
        const effectiveSsl = args.ssl ?? resolveSsl();
        const values = Array.isArray(args.values) ? args.values : undefined;
        const {
          connectionTimeoutMillis: queryConnectionTimeout,
          idleTimeoutMillis: queryIdleTimeout,
          statementTimeoutMillis: queryStatementTimeout,
        } = resolveTimeouts(args);

        // Comparar ssl vía JSON stringify para detectar diferencias de config (undefined vs false vs object)
        const sslMismatch =
          effectiveSsl !== undefined || sslValue !== undefined
            ? JSON.stringify(effectiveSsl) !== JSON.stringify(sslValue)
            : false;

        // #5 (S3): cualquier fallo de pg se devuelve como envelope serializable en
        // vez de rechazar la tarea. Un reject no es capturable desde el browser
        // (el Chainable no tiene reject handler), así que el detalle se perdía sin
        // envolver; el envelope mantiene el panel rico y el Error redactado.
        if (
          host !== poolHost ||
          port !== poolPort ||
          database !== poolDatabase ||
          user !== poolUser ||
          password !== poolPassword ||
          sslMismatch ||
          queryStatementTimeout !== poolStatementTimeout ||
          // #10: un timeout por consulta distinto del Pool se ignoraba en el camino
          // pooled; incluirlo obliga a rutear por un Client dedicado. `idleTimeoutMillis`
          // es del Pool: el Client dedicado cierra al terminar la query, sin idle.
          queryConnectionTimeout !== poolConnectionTimeout ||
          queryIdleTimeout !== poolIdleTimeout
        ) {
          const client = new pg.Client({
            host,
            port,
            database,
            user,
            password,
            connectionTimeoutMillis: queryConnectionTimeout,
            ...(queryStatementTimeout !== undefined
              ? { statement_timeout: queryStatementTimeout }
              : {}),
            ...(effectiveSsl !== undefined ? { ssl: effectiveSsl as never } : {}),
          });
          // #7: un 'error' del Client (socket caído) sin listener tumba el proceso
          // Node de Cypress; mismo tratamiento best-effort que el Pool.
          client.on("error", (err: unknown) => {
            console.error(
              "[cypress-backend-tool] db client error (continuing):",
              err instanceof Error ? err.message : err,
            );
          });
          try {
            await client.connect();
            const result =
              values !== undefined
                ? await client.query(args.query, values)
                : await client.query(args.query);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
          } finally {
            try {
              await client.end();
            } catch (_e) {
              void _e;
            }
          }
        }
        const result =
          values !== undefined
            ? await pool.query(args.query, values)
            : await pool.query(args.query);
        return { rows: result.rows, rowCount: result.rowCount ?? 0 };
      } catch (err) {
        return dbQueryFailure(err);
      }
    },
  });

  if (config === undefined) {
    return { dbTaskPrefix: prefix };
  }
  // One-line setup: merge the setup-time snapshot into config.expose without
  // clobbering consumer keys — fill only absent-or-undefined entries, except
  // dbTaskPrefix which is always the resolved single source of truth (S6).
  const snapshot: Record<string, string> = {
    dbTaskPrefix: prefix,
    dbHost: readEnv("HOST"),
    dbPort: readEnv("PORT"),
    dbDatabase: readEnv("NAME", "database"),
  };
  const expose = (config.expose ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(snapshot)) {
    if (key === "dbTaskPrefix" || !(key in expose) || expose[key] === undefined) {
      expose[key] = value;
    }
  }
  config.expose = expose;
  return config;
}
