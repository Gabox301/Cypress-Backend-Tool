import { pushCapped } from "$lib/stores.svelte";
import type { ApiCall, CypressApiPluginConfig, DbQuery } from "$lib/types";
import {
  REDACTED_VALUE,
  redactApiRequest,
  redactApiResponse,
  redactErrorMessage,
  redactValue,
} from "$lib/utils/redaction";
import { readPluginConfig } from "./plugin-config";

/**
 * Almacenamiento por test, delimitado por el ID del test de Cypress. Se conserva
 * para los tests que leen esto directamente (p. ej. aserciones personalizadas
 * sobre el historial crudo de llamadas/consultas); la UI del plugin ya no
 * depende de él, lee los stores compartidos apiCalls/dbQueries en su lugar.
 *
 * #4 (S3): el CRUDO vive sólo en el ámbito del spec (este módulo). El objeto
 * `window` del AUT recibe únicamente proyecciones redactadas: la app bajo test
 * no tiene por qué ver headers, auth, bodies, SQL, bind values, filas ni
 * messages crudos. Las aserciones del usuario sobre valores crudos siguen
 * funcionando porque leen `getTestStore()`, no la ventana.
 */
export interface TestStore {
  apiCalls: ApiCall[];
  dbQueries: DbQuery[];
}

type RunnableState = { id?: string; _currentRetry?: unknown };

let currentTestKey: string | undefined;
let rawStore: TestStore = { apiCalls: [], dbQueries: [] };
const projectionKeys = new Map<string, string>();

function activeRunnable(): RunnableState | undefined {
  return cy.state("runnable") as RunnableState | undefined;
}

function activeTestId(): string {
  return activeRunnable()?.id || "unknown";
}

function activeRetry(): number {
  const retry = activeRunnable()?._currentRetry;
  return typeof retry === "number" ? retry : 0;
}

function activeTestKey(): string {
  return `${activeTestId()}#${activeRetry()}`;
}

function clearWindowProjection(testId: string): void {
  projectionKeys.delete(testId);
  const win = cy.state("window") as Window | undefined;
  const bucket = win?.__cypress_backend_tool__;
  if (bucket) delete bucket[testId];
}

/**
 * Sincroniza el store crudo con la ejecución activa. La clave incluye el intento
 * (`_currentRetry`): Cypress reusa el `id` del runnable en un retry, así que
 * comparar sólo el id arrastraba el historial del intento fallido.
 */
function syncActiveTest(): void {
  const testKey = activeTestKey();
  if (testKey !== currentTestKey) {
    currentTestKey = testKey;
    rawStore = { apiCalls: [], dbQueries: [] };
    const testId = activeTestId();
    const seenKey = projectionKeys.get(testId);
    // Mismo id con otro intento = retry: la proyección debe arrancar limpia.
    // Un id nuevo conserva el comportamiento previo (bucket propio por id).
    if (seenKey !== undefined && seenKey !== testKey) {
      clearWindowProjection(testId);
    }
  }
}

/**
 * Store crudo del test en curso (ámbito del spec). Nunca se publica en `window`.
 * Se recrea al cambiar de test o de intento (retry) para no arrastrar entradas.
 */
export function getTestStore(): TestStore {
  syncActiveTest();
  return rawStore;
}

/**
 * Reinicia el store crudo y la proyección de `window` del test activo. El
 * `beforeEach` de hooks.ts lo llama junto con los stores de UI para que cada
 * test (y cada retry) arranque limpio.
 */
export function resetTestStore(): void {
  currentTestKey = activeTestKey();
  rawStore = { apiCalls: [], dbQueries: [] };
  clearWindowProjection(activeTestId());
}

/**
 * Contenedor de proyecciones en el AUT. Es lo que Cypress expone a la app bajo
 * test vía `window.__cypress_backend_tool__`; sólo guarda valores redactados.
 */
function windowProjection(): TestStore {
  const win = cy.state("window") as Window;
  if (!win.__cypress_backend_tool__) {
    win.__cypress_backend_tool__ = {};
  }
  const testId = activeTestId();
  const testKey = activeTestKey();
  if (projectionKeys.get(testId) !== testKey || !win.__cypress_backend_tool__[testId]) {
    projectionKeys.set(testId, testKey);
    win.__cypress_backend_tool__[testId] = { apiCalls: [], dbQueries: [] };
  }
  return win.__cypress_backend_tool__[testId];
}

/**
 * Proyección redactada de una llamada HTTP (misma política que logs y paneles).
 * El opt-out por request (`redact: false`) se descarta acá: cubre la exhibición
 * en logs y paneles (ámbito del spec), no el global `window` de la AUT, que es
 * alcanzable por el código de la app bajo test. Falla cerrado.
 */
function projectApiCall(call: ApiCall, settings: CypressApiPluginConfig): ApiCall {
  const request = { ...call.request } as ApiCall["request"] & { redact?: unknown };
  delete request.redact;
  const projected: ApiCall = {
    ...call,
    request: redactApiRequest(request, settings),
    response: redactApiResponse(call.response, settings),
  };
  if (call.error !== undefined) projected.error = redactErrorMessage(call.error, settings);
  return projected;
}

/** Proyección redactada de una consulta: SQL, filas y message de error. */
function projectDbQuery(query: DbQuery, settings: CypressApiPluginConfig): DbQuery {
  if (!settings.hideCredentials) return query;
  const options = settings.hideCredentialsOptions;
  const projected: DbQuery = { ...query };
  if (options.query) projected.query = REDACTED_VALUE;
  if (projected.result !== null) {
    projected.result = options.body ? (redactValue(query.result) as unknown[]) : projected.result;
  }
  if (query.error !== undefined) projected.error = redactErrorMessage(query.error, settings);
  return projected;
}

/**
 * Registra una llamada HTTP: crudo en el store del spec, proyección redactada en
 * el objeto `window` del AUT (#4). Único punto de escritura para que la
 * invariante "window sólo lleva proyecciones" no dependa de cada call site.
 */
export function recordApiCall(call: ApiCall): void {
  pushCapped(getTestStore().apiCalls, call);
  pushCapped(windowProjection().apiCalls, projectApiCall(call, readPluginConfig()));
}

/** Registra una consulta: crudo en el spec, proyección redactada en `window` (#4). */
export function recordDbQuery(query: DbQuery): void {
  pushCapped(getTestStore().dbQueries, query);
  pushCapped(windowProjection().dbQueries, projectDbQuery(query, readPluginConfig()));
}
