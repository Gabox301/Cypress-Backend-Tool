import { apiCalls, pluginConfig } from "$lib/stores.svelte";
import type { ApiCall } from "$lib/types";
import { scheduleEntryRefresh } from "./entry-refresh";
import { deepEqual } from "./expect-matcher";

const MAX_DEBUG_ENTRIES = 100;
const MAX_DEBUG_CHARS = 500;

function safePreview(value: unknown, max = 200): string {
  try {
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    return (raw ?? String(value)).slice(0, max);
  } catch {
    return String(Object.prototype.toString.call(value)).slice(0, max);
  }
}

/**
 * Extrae texto de `extra.message` sin el `[object Object]` de `String()`
 * sobre objetos (regla `no-base-to-string`): strings tal cual, `Error` por
 * su `message`, objetos con `message` de texto por ese campo y resto por JSON.
 */
function messagePreview(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (value instanceof Error) return value.message;
  const message = (value as { message?: unknown }).message;
  if (typeof message === "string" && message.length > 0) return message;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function debugLog(...parts: unknown[]): void {
  try {
    if (!pluginConfig.CYPRESS_PLUGIN_DEBUG) return;
    const g = globalThis as Record<string, unknown>;
    if (!Array.isArray(g.__cbtDebug)) g.__cbtDebug = [];
    const arr = g.__cbtDebug as unknown[];
    if (arr.length >= MAX_DEBUG_ENTRIES) arr.shift();
    arr.push(parts.map((p) => safePreview(p, MAX_DEBUG_CHARS)).join(" "));
  } catch {
    /* ignore */
  }
}

/**
 * Llamada activa para atribución (PH2-T2): `cy.http()` la fija al entregar la
 * respuesta en su `.then` final, de modo que los `expect()` del usuario
 * colorean ESA llamada aunque otra haya completado después (alias). Sin activa
 * (o con id desconocido) se busca en todas, más reciente primero. El coloreo
 * sigue siendo solo HTTP: `cy.query()` nunca entra a `apiCalls`.
 */
let activeCallId: string | null = null;

export function setActiveApiCall(id: string | null): void {
  activeCallId = id;
}

/** Candidatas en orden: activa primero, luego el resto más reciente primero. */
function candidateCalls(): ApiCall[] {
  const ordered = [...apiCalls].reverse();
  if (activeCallId !== null) {
    const idx = ordered.findIndex((c) => c.id === activeCallId);
    if (idx > 0) {
      const [active] = ordered.splice(idx, 1);
      if (active !== undefined) ordered.unshift(active);
    }
  }
  return ordered;
}

function isSameObject(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  return deepEqual(a, b);
}

/**
 * `true` si la aserción de Chai fue negada (`expect(x).to.not.eq(...)`).
 * El flag vive en `Assertion.__flags.negate`; el interceptor lo reenvía tal cual.
 */
function isNegated(flags: unknown): boolean {
  if (!flags || typeof flags !== "object") return false;
  return (flags as { negate?: unknown }).negate === true;
}

/**
 * Busca la ruta de claves hacia un valor o sub-objeto dentro de un objeto raíz.
 */
export function findPathInObject(
  root: unknown,
  target: unknown,
  visited = new Set<unknown>(),
): string[] | null {
  if (root === target) return [];
  if (root === null || root === undefined || typeof root !== "object") return null;
  if (visited.has(root)) return null;
  visited.add(root);

  if (Array.isArray(root)) {
    for (let i = 0; i < root.length; i++) {
      if (root[i] === target) return [String(i)];
      const subPath = findPathInObject(root[i], target, visited);
      if (subPath) return [String(i), ...subPath];
    }
  } else {
    for (const [k, v] of Object.entries(root as Record<string, unknown>)) {
      if (v === target) return [k];
      const subPath = findPathInObject(v, target, visited);
      if (subPath) return [k, ...subPath];
    }
  }

  return null;
}

/**
 * Asigna un valor en un objeto siguiendo una ruta de claves jerárquicas.
 */
export function setDeepValue(obj: Record<string, unknown>, path: string[], value: unknown) {
  if (path.length === 0) return;
  let curr = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i];
    if (segment === undefined) continue;
    if (!(segment in curr) || typeof curr[segment] !== "object" || curr[segment] === null) {
      curr[segment] = {};
    }
    curr = curr[segment] as Record<string, unknown>;
  }
  const last = path[path.length - 1];
  if (last === undefined) return;
  curr[last] = value;
}

/**
 * Convierte una lista de cookies [{name, value, ...}] al mapa nombre→valor
 * registrado en `expect.cookies` (misma convención que `expect.headers`).
 */
function cookiesArrayToMap(list: unknown): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  if (!Array.isArray(list)) return map;
  for (const entry of list) {
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as Record<string, unknown>).name === "string"
    ) {
      const rec = entry as Record<string, unknown>;
      map[rec.name as string] = rec.value;
    }
  }
  return map;
}

/**
 * Asegura el mapa nombre→valor de `expect.cookies` (misma convención que
 * `expect.headers`) y lo devuelve para registrar entradas por cookie.
 */
function ensureCookiesMap(expectObj: Record<string, unknown>): Record<string, unknown> {
  if (
    !expectObj.cookies ||
    typeof expectObj.cookies !== "object" ||
    Array.isArray(expectObj.cookies)
  ) {
    expectObj.cookies = {};
  }
  return expectObj.cookies as Record<string, unknown>;
}

/**
 * Reconoce `expect(x).to.be.null` / `.to.be.undefined`, las únicas aserciones
 * que Chai despacha SIN expected/actual (el interceptor debe sintetizarlos).
 *
 * No se busca "null"/"undefined" como substring del template: `.include('null')`
 * o `.property('null')` también lo mencionan y registraban una expectativa null
 * falsa. La decisión usa los flags + el valor observado:
 * - `flags.negate`: negación real de Chai (misma semántica que #13);
 * - `flags.property`: marcador del overlay de `.property()` — una aserción de
 *   propiedad nunca es una aserción nullish sobre el target;
 * - `flags.null` / `flags.undefined`: variantes/plugins de Chai que los exponen
 *   (el core de Chai no los setea);
 * - template EXACTO de Chai como fallback (`... to be null$`);
 * - `target` (`this._obj`): una aserción no negada solo pasa si el target es
 *   realmente nullish, así que cualquier otro target descarta el falso positivo.
 */
function resolveNullishAssertion(
  target: unknown,
  expected: unknown,
  actual: unknown,
  flags: Record<string, unknown> | undefined,
  message: unknown,
  negatedMsg: unknown,
): "null" | "undefined" | null {
  if (expected !== undefined || actual !== undefined) return null;
  if (flags?.property === true) return null;
  const negated = flags?.negate === true;
  const template =
    typeof (negated ? negatedMsg : message) === "string"
      ? String(negated ? negatedMsg : message)
      : "";
  const kind =
    flags?.null === true || /(?:^|\s)be null$/.test(template)
      ? "null"
      : flags?.undefined === true || /(?:^|\s)be undefined$/.test(template)
        ? "undefined"
        : null;
  if (!kind) return null;
  // Un `.to.be.null`/.to.be.undefined no negado pasa SOLO si el target es
  // nullish; un objeto que contiene "null" en el texto no es esta aserción.
  if (!negated && (kind === "null" ? target !== null : target !== undefined)) return null;
  return kind;
}

/**
 * Procesa una aserción de Chai y la vincula con la llamada API más reciente.
 */
export function recordAssertionOnApiCall(
  target: unknown,
  expected: unknown,
  actual: unknown,
  extra?: { message?: unknown; negatedMsg?: unknown; flags?: unknown; passed?: boolean },
) {
  debugLog(
    "assert target=",
    safePreview(String(target).slice(0, 80)),
    " expected=",
    safePreview(expected),
    " actual=",
    safePreview(actual),
    " msg=",
    safePreview(messagePreview(extra?.message).slice(0, 60)),
    " apiCalls=",
    apiCalls.length,
  );
  if (apiCalls.length === 0) return;

  // #13 — Chai entrega `expression` SIN aplicar la negación (chai/utils/test.js:
  // `negate ? !expr : expr`). Normalizar con el flag `negate` evita dos errores:
  //   • una aserción negada EXITOSA llega con `passed === false` y se descartaba;
  //   • una aserción negada FALLIDA llega con `passed === true` y se pintaba.
  // Una aserción que falló (en cualquier ruta) no es evidencia: nunca pinta.
  const negated = isNegated(extra?.flags);
  const assertionPassed =
    extra?.passed === undefined ? true : negated ? !extra.passed : extra.passed;
  if (!assertionPassed) return;
  // null/undefined sin expected/actual: sintetiza con el target observado, no
  // por substring del mensaje (#chai-b). Se hace aquí para que la atribución
  // completa sea verificable sin montar el realm de Chai.
  const nullishKind = resolveNullishAssertion(
    target,
    expected,
    actual,
    extra?.flags as Record<string, unknown> | undefined,
    extra?.message,
    extra?.negatedMsg,
  );
  if (nullishKind) {
    if (negated) {
      // Negada: el valor OBSERVADO es la evidencia (verde), nunca el prohibido.
      expected = target;
      actual = target;
    } else {
      expected = nullishKind === "null" ? null : undefined;
      actual = target;
    }
  }
  // En una aserción negada, `expected` es el valor PROHIBIDO: registrar el valor
  // observado es lo que refleja la aserción (verde), nunca el prohibido (mismatch).
  const expectedValue = negated && actual !== undefined ? actual : expected;

  // Las aserciones del test mutan `call.expect` DESPUÉS del montaje de la
  // entrada; programar un refresh diferido para que EntryPanel re-evalúe el
  // expect con la referencia nueva una vez que el bloque síncrono termine.
  // Solo para la llamada ATRIBUIDA (antes: siempre la última).
  function track(call: ApiCall): Record<string, unknown> {
    if (!call.expect || typeof call.expect !== "object") {
      call.expect = {};
    }
    scheduleEntryRefresh(call.id);
    return call.expect as Record<string, unknown>;
  }

  // 1. Aserción directa sobre status: expect(response.status).to.eq(...)
  // T8: una aserción FALLIDA no pinta pills — su expected ≠ actual no es
  // evidencia de nada. Los primitivos no tienen procedencia (un .eq que pasa
  // sobre response.status y uno sobre rows.length con igual valor son
  // indistinguibles aquí), así que al menos un fallo nunca debe colorear.
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (target === response.status) {
      const expectObj = track(call);
      expectObj.status = expectedValue !== undefined ? expectedValue : actual;
      debugLog("status-set=" + expectObj.status);
      return;
    }
  }

  // 2. Aserción sobre el objeto response completo: expect(response).to.have.property('status', 200)
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (isSameObject(target, response)) {
      const expectObj = track(call);
      if (typeof expectedValue === "object" && expectedValue !== null) {
        Object.assign(expectObj, expectedValue);
      }
      return;
    }
  }

  // 3. Aserción directa sobre response.headers
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (isSameObject(target, response.headers)) {
      const expectObj = track(call);
      if (!expectObj.headers || typeof expectObj.headers !== "object") {
        expectObj.headers = {};
      }
      if (typeof expectedValue === "object" && expectedValue !== null) {
        Object.assign(expectObj.headers as Record<string, unknown>, expectedValue);
      }
      return;
    }
  }

  // 4. Aserción directa sobre response.body: expect(response.body).to.deep.eq(...) o .include(...)
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (isSameObject(target, response.body)) {
      const expectObj = track(call);
      if (!expectObj.body || typeof expectObj.body !== "object") {
        expectObj.body = {};
      }
      if (typeof expectedValue === "object" && expectedValue !== null) {
        Object.assign(expectObj.body as Record<string, unknown>, expectedValue);
      } else if (expectedValue !== undefined) {
        expectObj.body = expectedValue;
      }
      return;
    }
  }

  // 7. Aserción directa sobre response.cookies: expect(response.cookies).to.deep.eq([...])
  // Forma registrada: mapa nombre→valor (igual que expect.headers) para que
  // ACM-02 coloree filas por nombre comparando valores crudos (sin redactar).
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (response.cookies && isSameObject(target, response.cookies)) {
      const expectObj = track(call);
      const cookiesMap = ensureCookiesMap(expectObj);
      if (Array.isArray(expectedValue)) {
        Object.assign(cookiesMap, cookiesArrayToMap(expectedValue));
      } else if (typeof expectedValue === "object" && expectedValue !== null) {
        Object.assign(cookiesMap, expectedValue);
      }
      return;
    }
  }

  // 5. Aserción sobre un campo o sub-propiedad de response.body:
  // e.g. expect(response.body.name).to.eq('Leanne Graham') o expect(response.body.address.city).to.eq(...)
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (response.body && typeof response.body === "object") {
      const path = findPathInObject(response.body, target);
      if (path) {
        const expectObj = track(call);
        if (!expectObj.body || typeof expectObj.body !== "object") {
          expectObj.body = {};
        }
        const valToSet =
          expectedValue !== undefined ? expectedValue : actual !== undefined ? actual : target;
        setDeepValue(expectObj.body as Record<string, unknown>, path, valToSet);
        return;
      }
    }
  }

  // 6. Aserción sobre headers individuales
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (response.headers && typeof response.headers === "object") {
      const path = findPathInObject(response.headers, target);
      if (path) {
        const expectObj = track(call);
        if (!expectObj.headers || typeof expectObj.headers !== "object") {
          expectObj.headers = {};
        }
        const valToSet =
          expectedValue !== undefined ? expectedValue : actual !== undefined ? actual : target;
        setDeepValue(expectObj.headers as Record<string, unknown>, path, valToSet);
        return;
      }
    }
  }

  // 8. Aserción sobre el valor de una cookie nombrada:
  // e.g. expect(response.cookies[0].value).to.eq('abc')
  // La ruta de índices se traduce al nombre de la cookie para mantener el mapa.
  for (const call of candidateCalls()) {
    const response = call.response;
    if (!response) continue;
    if (response.cookies && Array.isArray(response.cookies)) {
      const path = findPathInObject(response.cookies, target);
      if (path) {
        const index = Number(path[0]);
        const cookieAt = Number.isInteger(index) ? response.cookies[index] : undefined;
        const cookieName =
          cookieAt && typeof cookieAt === "object" && typeof cookieAt.name === "string"
            ? cookieAt.name
            : undefined;
        if (cookieName) {
          const expectObj = track(call);
          const cookiesMap = ensureCookiesMap(expectObj);
          const valToSet =
            expectedValue !== undefined ? expectedValue : actual !== undefined ? actual : target;
          if (path.length === 1) {
            // target es el objeto cookie completo: extraer su valor
            if (
              valToSet &&
              typeof valToSet === "object" &&
              "value" in (valToSet as Record<string, unknown>)
            ) {
              cookiesMap[cookieName] = (valToSet as Record<string, unknown>).value;
            } else {
              cookiesMap[cookieName] = valToSet;
            }
          } else if (path[1] === "value") {
            cookiesMap[cookieName] = valToSet;
          }
          // Otras sub-props (domain/path/expires/...) no son comparaciones de valor
          // para el coloreado por nombre: se omiten para no corromper el mapa.
        }
        return;
      }
    }
  }
}

interface ChaiPrototype {
  assert: (
    expression: boolean,
    message: unknown,
    negatedMsg: unknown,
    expected?: unknown,
    actual?: unknown,
    showDiff?: boolean,
  ) => unknown;
  property?: (...args: unknown[]) => unknown;
}

interface ChaiWithAssertion {
  Assertion?: {
    prototype?: ChaiPrototype;
  };
}

let isInterceptorInstalled = false;

/**
 * Intercepta Chai.Assertion.prototype.assert para capturar automáticamente
 * las aserciones ejecutadas en los tests de Cypress y colorear el ResponsePanel.
 */
export function setupChaiExpectInterceptor() {
  if (isInterceptorInstalled) return;

  let chaiInstance: ChaiWithAssertion | undefined;
  // Prioridad 1: globalThis — el módulo del plugin corre en el spec-bridge realm, el
  // MISMO donde Cypress 15 expone `specWindow.chai` (y por tanto `globalThis.chai`).
  // Cypress.chai ya no existe en Cypress 15 (null), así que debe quedar como fallback.
  if (typeof globalThis !== "undefined") {
    chaiInstance = (globalThis as unknown as { chai?: ChaiWithAssertion }).chai;
  }
  if (!chaiInstance?.Assertion?.prototype && typeof window !== "undefined") {
    chaiInstance = (window as unknown as { chai?: ChaiWithAssertion }).chai;
  }
  if (!chaiInstance?.Assertion?.prototype && typeof Cypress !== "undefined") {
    chaiInstance = (Cypress as unknown as { chai?: ChaiWithAssertion }).chai;
  }

  if (!chaiInstance?.Assertion?.prototype) {
    debugLog("setup:chai-not-ready");
    return;
  }

  const proto = chaiInstance.Assertion.prototype;
  const originalAssert = proto.assert;

  proto.assert = function (
    this: { _obj?: unknown; __flags?: Record<string, unknown> },
    expression: boolean,
    message: unknown,
    negatedMsg: unknown,
    expected?: unknown,
    actual?: unknown,
    showDiff?: boolean,
  ) {
    try {
      recordAssertionOnApiCall(this._obj, expected, actual, {
        message,
        negatedMsg,
        flags: this.__flags,
        passed: expression,
      });
    } catch (err) {
      // Nunca romper el test, pero hacerlo observable con DEBUG: un fallo de
      // atribución silencioso pinta mal sin dejar rastro.
      debugLog("assert-intercept failed", safePreview(err));
    }
    return originalAssert.apply(this, [
      expression,
      message,
      negatedMsg,
      expected,
      actual,
      showDiff,
    ]);
  };

  // También interceptamos .property(name, val) para capturar:
  //   expect(response.body).to.have.property('name', 'val')
  //   expect(response.headers).to.have.property('content-type', 'val')
  //   expect(response.cookies).to.have.property('session', 'val')
  // Corre DESPUÉS de originalProperty (que dispara assert → recordAssertionOnApiCall)
  // para no pisar lo que este último pueda haber escrito cuando expected es escalar.
  if (typeof proto.property === "function") {
    const originalProperty = proto.property;
    proto.property = function (
      this: { _obj?: unknown; __flags?: Record<string, unknown> },
      ...args: unknown[]
    ) {
      const targetObjBefore = this._obj;
      // El assert interno de `.property(name)` no trae expected/actual y su
      // template puede mencionar "null"/"undefined" (nombre de la propiedad):
      // el marcador permite al interceptor descartar la síntesis nullish.
      const flags = this.__flags;
      const previousPropertyFlag = flags?.property;
      if (flags) flags.property = true;
      let result: unknown;
      try {
        result = originalProperty.apply(this, args);
      } finally {
        if (flags) {
          if (previousPropertyFlag === undefined) delete flags.property;
          else flags.property = previousPropertyFlag;
        }
      }
      try {
        const propName = args[0] as string;
        const expectedVal = args.length > 1 ? args[1] : undefined;
        if (apiCalls.length > 0) {
          const targetObj = targetObjBefore;
          const candidates = candidateCalls();
          // expect(response.body).to.have.property('name', 'val')
          const bodyCall = candidates.find(
            (c) => c.response?.body && isSameObject(c.response.body, targetObj),
          );
          if (bodyCall?.response?.body && propName) {
            if (!bodyCall.expect || typeof bodyCall.expect !== "object") bodyCall.expect = {};
            const expObj = bodyCall.expect as Record<string, unknown>;
            if (!expObj.body || typeof expObj.body !== "object") expObj.body = {};
            const actualVal = (targetObj as Record<string, unknown>)[propName];
            setDeepValue(
              expObj.body as Record<string, unknown>,
              [propName],
              expectedVal !== undefined ? expectedVal : actualVal,
            );
            scheduleEntryRefresh(bodyCall.id);
          } else {
            // expect(response.headers).to.have.property('content-type', 'val')
            const headersCall = candidates.find(
              (c) => c.response?.headers && isSameObject(c.response.headers, targetObj),
            );
            if (headersCall?.response?.headers && propName) {
              if (!headersCall.expect || typeof headersCall.expect !== "object")
                headersCall.expect = {};
              const expObj = headersCall.expect as Record<string, unknown>;
              if (!expObj.headers || typeof expObj.headers !== "object") expObj.headers = {};
              const actualVal = (targetObj as Record<string, unknown>)[propName];
              (expObj.headers as Record<string, unknown>)[propName] =
                expectedVal !== undefined ? expectedVal : actualVal;
              scheduleEntryRefresh(headersCall.id);
            } else {
              // expect(response.cookies).to.have.property('session', 'val')
              // La propiedad es el nombre de la cookie (o su índice en la lista);
              // se registra en el mapa nombre→valor (igual que expect.headers).
              const cookiesCall = candidates.find(
                (c) => c.response?.cookies && isSameObject(c.response.cookies, targetObj),
              );
              if (cookiesCall?.response?.cookies && propName) {
                const propKey = propName as string;
                const isIndexProp = /^\d+$/.test(propKey);
                const byIndex = isIndexProp
                  ? cookiesCall.response.cookies[Number(propKey)]
                  : undefined;
                const indexedName =
                  byIndex && typeof byIndex === "object" && typeof byIndex.name === "string"
                    ? byIndex.name
                    : undefined;
                if (propKey !== "length" && (!isIndexProp || indexedName)) {
                  if (!cookiesCall.expect || typeof cookiesCall.expect !== "object")
                    cookiesCall.expect = {};
                  const expObj = cookiesCall.expect as Record<string, unknown>;
                  const cookiesMap = ensureCookiesMap(expObj);
                  const cookieName = indexedName ?? propKey;
                  const actualVal = (targetObj as Record<string, unknown>)[propKey];
                  const indexedVal = byIndex ? (byIndex.value ?? actualVal) : undefined;
                  cookiesMap[cookieName] =
                    expectedVal !== undefined ? expectedVal : (indexedVal ?? actualVal);
                  scheduleEntryRefresh(cookiesCall.id);
                }
              }
            }
          }
        }
      } catch (err) {
        // Nunca romper el test, pero hacerlo observable con DEBUG.
        debugLog("property-intercept failed", safePreview(err));
      }
      return result;
    };
  }

  isInterceptorInstalled = true;
  debugLog(
    "setup:installed chai=" + !!chaiInstance.Assertion + " protoAssert=" + typeof proto.assert,
  );
}
