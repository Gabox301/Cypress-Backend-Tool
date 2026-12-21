import { addDbQuery } from "$lib/stores.svelte";
import type { DbQuery } from "$lib/types";
import { newCallId, nowMs } from "$lib/utils/metrics";
import { REDACTED_VALUE, redactValue } from "$lib/utils/redaction";
import { reserveCallPlaceholder } from "../support/command-ui";
import { logDebug } from "../support/debug";
import { readPluginConfig } from "../support/plugin-config";
import type { DbConnectionOptions, DbQueryResponse, DbTaskResult } from "../support/plugin-types";
// #5 (S3): el envelope de fallo lo define el handler Node; acá sólo se importa
// el TIPO (erased en build), nunca el módulo, que arrastra `pg`.
import type { DbQueryFailure } from "../node/tasks";
import { showDbQueryUi } from "../support/plugin-ui";
import { recordDbQuery } from "../support/test-store";

/** Bounded del valor inválido en el Error lanzado (#6); el panel no se trunca. */
const MAX_THROWN_RECEIVED_CHARS = 500;

/** Claves de endpoint que identifican conexión en las overrides por consulta (#4/S11). */
const ENDPOINT_KEYS = ["host", "port", "database"] as const;

/** `''`, `null` y `undefined` cuentan como ausentes: no identifican un endpoint. */
function valueMissing(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * #4/S11: `cy.query(sql, {})` no es intención de conexión; sólo host/port/database
 * identifican un endpoint. `user`/`password` son credenciales y por sí solas no
 * dicen a qué servidor conectarse.
 */
function connectionOptionsHaveEndpointKey(options: DbConnectionOptions | undefined): boolean {
  if (options === undefined || options === null) return false;
  const record = options as Record<string, unknown>;
  return ENDPOINT_KEYS.some((key) => !valueMissing(record[key]));
}

/**
 * #5 (S3): `db:query` NUNCA rechaza — el fallo de pg llega como envelope
 * `{ok:false, code, message}` en el valor resuelto, porque un Chainable de
 * Cypress no tiene reject handler (`then(fn, options)` descarta el segundo
 * callback) y el detalle de pg se escapaba crudo. El predicado se replica acá
 * porque importar el módulo Node arrastraría `pg` al bundle del browser.
 */
function isDbQueryFailure(value: unknown): value is DbQueryFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/**
 * #5 (S3): código del rechazo de `db:query` para el Error envuelto. El envelope
 * normaliza el SQLSTATE a `string | null`; sin código útil se rotula
 * `unknown cause`. El detalle crudo queda en el panel.
 */
function postgresCause(code: string | null | undefined): string {
  if (typeof code === "string" && code.trim() !== "") {
    return `postgres ${truncateForThrown(code.trim(), 40)}`;
  }
  return "unknown cause";
}

/** Recorta texto para el canal CI/AUT dejando marca explícita del recorte. */
function truncateForThrown(text: string, max = MAX_THROWN_RECEIVED_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}… [truncated, ${text.length} chars total]`;
}

/** Proyección segura del resultado inválido: JSON con fallbacks que no lanzan. */
function safeReceivedProjection(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  try {
    const json = JSON.stringify(value);
    if (typeof json === "string") return json;
  } catch {
    // BigInt, circular o `toJSON` hostil: probamos la siguiente proyección.
  }
  try {
    // eslint-disable-next-line typescript/no-base-to-string -- fallback intencional cuando JSON.stringify no produce texto
    return String(value);
  } catch {
    return `[unreadable ${typeof value}]`;
  }
}

export function registerQueryCommand(): void {
  Cypress.Commands.add(
    "query",
    (
      query: string,
      valuesOrOptions?: unknown[] | DbConnectionOptions,
      maybeConnectionOptions?: DbConnectionOptions,
    ) => {
      const values = Array.isArray(valuesOrOptions) ? valuesOrOptions : undefined;
      const connectionOptions = (
        Array.isArray(valuesOrOptions) ? maybeConnectionOptions : valuesOrOptions
      ) as DbConnectionOptions | undefined;
      const dbTaskPrefix = (Cypress.expose("dbTaskPrefix") as string) ?? "";
      const redactionSettings = readPluginConfig();
      const startTime = nowMs();
      const queryId = newCallId();
      // Placeholder en orden de llamada — ver command-ui.
      reserveCallPlaceholder(queryId, "query");

      // Renders a failure UI entry (store + log + mount + snapshot) for the
      // sync-degraded/D2/QIR paths below. Never throws: a render problem must
      // not mask the original error that the caller rethrows so Cypress still
      // fails the command.
      function renderDbFailure(connectionId: string, database: string, errorMessage: string): void {
        try {
          const dbCall: DbQuery = {
            id: queryId,
            connectionId,
            query,
            result: null,
            rowCount: 0,
            error: errorMessage,
            duration: nowMs() - startTime,
            timestamp: Date.now(),
            database,
          };
          addDbQuery(dbCall);
          recordDbQuery(dbCall);
          const logQuery =
            redactionSettings.hideCredentials && redactionSettings.hideCredentialsOptions.query
              ? REDACTED_VALUE
              : query;
          const logValues =
            values !== undefined &&
            redactionSettings.hideCredentials &&
            redactionSettings.hideCredentialsOptions.query
              ? redactValue(values)
              : values;
          // One-policy redaction mapping for the free-text error: DB messages may
          // echo query text, so the log projection hides them under
          // hideCredentials while the store keeps the raw message for assertions.
          const logError = redactionSettings.hideCredentials ? REDACTED_VALUE : errorMessage;
          const log = Cypress.log({
            name: "QUERY",
            autoEnd: false,
            message: logQuery,
            snapshot: false,
            consoleProps: () => ({
              query: logQuery,
              values: logValues,
              result: null,
              duration: dbCall.duration,
              error: logError,
            }),
          } as Partial<Cypress.LogConfig> & { snapshot?: boolean });
          showDbQueryUi(dbCall, log);
        } catch (e) {
          logDebug("query failure UI render failed", e);
        }
      }

      // Resolve host/port/database SYNCHRONOUSLY at command execution: per-query
      // connectionOptions first, then the setup-time expose snapshot written by
      // setupDatabaseTasks(on, config), then local fallbacks. Exactly ONE
      // cy.task(db:query) follows with a single-level .then — no nested cy.*
      // inside .then and no Promise casts — so Cypress thenable interop has no
      // inner yield to lose. The db:getConfig TASK stays registered for backward
      // compatibility but cy.query no longer calls it.
      const exposedHost = Cypress.expose("dbHost") as string | undefined;
      const exposedPort = Cypress.expose("dbPort") as string | number | undefined;
      const exposedDatabase = Cypress.expose("dbDatabase") as string | undefined;
      // setupDatabaseTasks escribe '' cuando no hay env: el snapshot existe pero
      // no identifica ningún endpoint real — '' cuenta como ausente para fallar
      // cerrado en vez de consultar localhost en silencio.
      const snapshotAbsent =
        valueMissing(exposedHost) && valueMissing(exposedPort) && valueMissing(exposedDatabase);
      // #4: un objeto de overrides sin claves de endpoint (`{}`, `{log:false}`,
      // `{user,password}`) no identifica un endpoint; sólo host/port/database lo hacen.
      // Partial con host vale como intención (se resuelve por segmento).
      if (!connectionOptionsHaveEndpointKey(connectionOptions) && snapshotAbsent) {
        // Sync-degraded (ex D1): no per-query endpoint overrides and no setup
        // snapshot, so the real endpoint is unknown — fail closed with the
        // 'unknown' sentinel instead of silently querying the local fallbacks.
        const reason =
          `database connection is unknown: no connection details in per-query ` +
          `connectionOptions (host/port/database) and no ` +
          `setupDatabaseTasks(on, config) expose snapshot (dbHost/dbPort/dbDatabase)`;
        // S4: el panel conserva el detalle crudo (query incluida) para
        // diagnóstico y aserciones; el Error lanzado es el canal CI/AUT
        // visible y solo lleva identificadores, nunca el SQL.
        renderDbFailure("unknown", "unknown", `${reason} — for query: ${query}`);
        throw new Error(`cy.query failed: ${reason} — for query: ${REDACTED_VALUE}`);
      }
      const host = connectionOptions?.host || exposedHost || "localhost";
      const port = connectionOptions?.port || Number(exposedPort) || 5432;
      const database = connectionOptions?.database || exposedDatabase || "test_db";
      const safeOverrides: Record<string, unknown> = {
        ...(connectionOptions as Record<string, unknown> | undefined),
      };
      // GUA-1: clobber-proof — a foreign `query`/`values` key inside
      // connectionOptions must never override the positional arguments.
      delete safeOverrides.query;
      delete safeOverrides.values;
      const queryArgs = {
        ...safeOverrides,
        query,
        ...(values !== undefined ? { values } : {}),
      };
      const taskOptions = redactionSettings.hideCredentials ? { log: false } : undefined;
      const queryTask = cy.task<DbTaskResult | DbQueryFailure>(
        `${dbTaskPrefix}db:query`,
        queryArgs,
        taskOptions,
      );
      // #5 (S3): un solo callback — el handler del task nunca rechaza, así que
      // el fallo llega como valor (envelope) y no como rejection del Chainable.
      return queryTask.then((result) => {
        // El envelope se detecta ANTES del guard QIR-1: un fallo no trae `rows` y
        // sin esto se reportaría como "invalid db:query result" filtrando el
        // message crudo de pg dentro del `received`.
        if (isDbQueryFailure(result)) {
          const connectionId = `${host}:${port}/${database}`;
          renderDbFailure(connectionId, database, result.message);
          throw new Error(
            `cy.query failed: db:query rejected (${postgresCause(result.code)}) ` +
              `— connectionId ${connectionId}`,
          );
        }
        // QIR-1: fail closed on invalid db:query results (foreign, overriding,
        // or older task handler, or a transport edge resolving undefined, null,
        // or a rowless object). Without this guard `result.rows` below throws
        // an orphan TypeError with no panel entry; reuse renderDbFailure so the
        // failure stays visible like cy.http errors instead of going green.
        const resultRows = (result as unknown as { rows?: unknown } | null | undefined)?.rows;
        if (!result || !Array.isArray(resultRows)) {
          const rawResult: unknown = result;
          const received = safeReceivedProjection(rawResult);
          // GUA-2: enriched diagnostics — the panel entry and the rethrown
          // error carry the same evidence so H1 (stale/foreign handler or
          // transport edge) vs H2 is decidable without re-running.
          const taskName = `${dbTaskPrefix}db:query`;
          const connectionId = `${host}:${port}/${database}`;
          const queryArgKeys = Object.keys(queryArgs).join(", ");
          const diagnostics =
            `— connectionId: ${connectionId}, queryArgs keys: [${queryArgKeys}], ` +
            `typeof result: ${typeof rawResult}`;
          // S4: misma separación que en el path sync-degraded — panel rico,
          // Error lanzado sin SQL ni bind values.
          renderDbFailure(
            connectionId,
            database,
            `invalid ${taskName} result (expected {rows,rowCount}, got ${received}) ` +
              `${diagnostics} — for query: ${query}`,
          );
          // #6: el `received` del Error lanzado va acotado; el panel conserva
          // el valor inválido completo para diagnóstico.
          throw new Error(
            `cy.query failed: invalid ${taskName} result (expected {rows,rowCount}, got ` +
              `${truncateForThrown(received)}) ${diagnostics} — for query: ${REDACTED_VALUE}`,
          );
        }
        const queryRows = resultRows as unknown[];
        const dbResponse: DbQueryResponse = {
          rows: queryRows,
          rowCount: result.rowCount ?? queryRows.length,
          duration: nowMs() - startTime,
          query,
          ...(values !== undefined ? { values } : {}),
        };
        const dbCall: DbQuery = {
          id: queryId,
          connectionId: `${host}:${port}/${database}`,
          query,
          result: queryRows,
          rowCount: result.rowCount ?? queryRows.length,
          duration: nowMs() - startTime,
          timestamp: Date.now(),
          database,
        };
        addDbQuery(dbCall);
        recordDbQuery(dbCall);
        // Misma lógica que cy.http(): el log se crea DESPUÉS de que cy.task haya
        // resuelto, de modo que ningún snapshot interno de pase de comando del AUT
        // previo al montaje puede inyectarse en él — el ÚNICO snapshot es el explícito
        // 'response' tomado después de montar la entrada.
        const logQuery =
          redactionSettings.hideCredentials && redactionSettings.hideCredentialsOptions.query
            ? REDACTED_VALUE
            : query;
        const logRows =
          redactionSettings.hideCredentials && redactionSettings.hideCredentialsOptions.body
            ? redactValue(queryRows)
            : queryRows;
        const logValues =
          values !== undefined &&
          redactionSettings.hideCredentials &&
          redactionSettings.hideCredentialsOptions.query
            ? redactValue(values)
            : values;
        const log = Cypress.log({
          name: "QUERY",
          autoEnd: false,
          message: logQuery,
          snapshot: false,
          consoleProps: () => ({
            query: logQuery,
            values: logValues,
            result: logRows,
            duration: dbResponse.duration,
            error: undefined,
          }),
        } as Partial<Cypress.LogConfig> & { snapshot?: boolean });
        showDbQueryUi(dbCall, log);
        return cy.wrap(dbResponse);
      });
    },
  );
}
