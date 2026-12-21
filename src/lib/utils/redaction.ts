import type { ApiRequest, ApiResponse, CypressApiPluginConfig } from "$lib/types";

export type CredentialRedactionSettings = Pick<
  CypressApiPluginConfig,
  "hideCredentials" | "hideCredentialsOptions"
>;

export const REDACTED_VALUE = "***";

function redactParams(params: string): string {
  return params
    .split("&")
    .map((param) => {
      const separator = param.indexOf("=");
      return separator === -1 ? param : `${param.slice(0, separator)}=${REDACTED_VALUE}`;
    })
    .join("&");
}

export function redactUrl(url: string, settings: CredentialRedactionSettings): string {
  if (!settings.hideCredentials) return url;

  const options = settings.hideCredentialsOptions;
  let redacted = url;
  if (options.auth) {
    redacted = redacted.replace(/^([a-z][a-z\d+.-]*:\/\/)[^/?#@]*@/i, "$1***@");
  }

  const hashIndex = redacted.indexOf("#");
  const hasFragment = hashIndex !== -1;
  const fragment = hasFragment ? redacted.slice(hashIndex + 1) : "";
  let base = hasFragment ? redacted.slice(0, hashIndex) : redacted;

  if (options.query) {
    const queryIndex = base.indexOf("?");
    if (queryIndex !== -1) {
      base = `${base.slice(0, queryIndex + 1)}${redactParams(base.slice(queryIndex + 1))}`;
    }
  }

  if (!hasFragment) return base;
  // El fragment no es parte de la query: sigue a `auth`, igual que las
  // credenciales userinfo de la URL (`auth: true` = "datos de autenticación e
  // información de usuario en la URL"). Con `query: false` NO se filtra
  // (`#access_token=...` es un token OAuth, no un parámetro de query), y con
  // `auth: false` queda visible como opt-out explícito.
  return `${base}#${options.auth && fragment ? REDACTED_VALUE : fragment}`;
}

/**
 * Política de sensibilidad (R1/R2/R3): biased a enmascarar. Dos reglas, en orden:
 *
 * 1. Substring sobre el nombre normalizado (minúsculas, solo alfanumérico):
 *    `pass`, `secret`, `token`, `jwt`, `oauth`, `cookie`, `cred`, `private`,
 *    `session`, `key`. Cubre `token2`, `JWTToken`, `userIDToken`, `accesskey`,
 *    `keys`, `passphrase`, `sessionId`, `api_key`, etc. Falsos positivos
 *    conocidos y aceptados (dirección segura, nunca fuga): `monkey`,
 *    `keyboard`, `compass`, `bypass` — sus valores siguen intactos para las
 *    aserciones y visibles con `redact: false`.
 * 2. Token exacto (partido por camel/snake/kebab/puntos) solo para la familia
 *    `auth`: `auth`, `authentication`, `authorization`. Por token y no por
 *    substring para no confundir `author` con `auth`.
 *
 * Identificadores como `author`, `title`, `username`, `email`, `id`, `name`
 * quedan visibles. Headers, auth, query y URL no usan esto: siguen con
 * enmascarado total vía `redactRecordValues`/`redactUrl`.
 */
const SENSITIVE_SUBSTRINGS = [
  "pass",
  "secret",
  "token",
  "jwt",
  "oauth",
  "cookie",
  "cred",
  "private",
  "session",
  "key",
];

/** Familia `auth`: solo match por token exacto (nunca substring: `author` ≠ `auth`). */
const AUTH_TOKENS = new Set(["auth", "authentication", "authorization"]);

function tokenizeKey(key: string): string[] {
  return key
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .map((t) => t.toLowerCase())
    .filter(Boolean);
}

/**
 * `true` cuando el nombre de campo sugiere secreto. Ver `SENSITIVE_SUBSTRINGS`:
 * `author` queda visible, `email`/`username` también.
 */
export function isSensitiveKey(key: string): boolean {
  const joined = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SENSITIVE_SUBSTRINGS.some((s) => joined.includes(s))) return true;
  return tokenizeKey(key).some((t) => AUTH_TOKENS.has(t));
}

/** Token URL dentro de un mensaje libre (hasta el próximo espacio o cierre de cita). */
const URL_IN_TEXT = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/gi;

/** Par `clave=valor` dentro de un mensaje libre. */
const PAIR_IN_TEXT = /([A-Za-z_][\w.-]*)=([^\s&,;]+)/g;

/**
 * Par `clave: valor` tipo header (con o sin comillas en el valor) dentro de un
 * mensaje libre. El valor se corta antes del próximo par `clave:` o delimitador
 * para no tragarse detalles posteriores.
 */
const HEADER_PAIR_IN_TEXT =
  /([A-Za-z_][\w.-]*)([ \t]*:[ \t]*)((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n,;"'{}[\]]+?))(?=\s+[A-Za-z_][\w.-]*[ \t]*:|[\r\n,;"'{}[\]]|$)/g;

/** Par `"clave": valor` dentro de un payload JSON embebido en el mensaje. */
const JSON_PAIR_IN_TEXT =
  /"((?:[^"\\]|\\.)*)"(\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/g;

/** Detalle `Key (columna)=(valor)` de errores de unicidad de PostgreSQL. */
const PG_KEY_DETAIL = /(\bKey\s*\([^)]*\)\s*=\s*\()[^)]*(\))/g;

/**
 * Detalle de error en texto libre (R4/#7, S9): un mensaje de driver o de red es
 * opaco, así que no tiene sección `headers`/`auth`/`body`/`query` a la que
 * atarse. Se aplica la política existente de forma conservadora: URLs
 * embebidas pasan por `redactUrl` (userinfo, query y fragment según opciones) y
 * en el resto del mensaje se enmascaran los pares `clave=valor`, los pares tipo
 * header `clave: valor`, los pares `"clave": valor` de JSON embebido y los
 * detalles `Key (columna)=(valor)` de PostgreSQL cuando la clave es sensible
 * (`isSensitiveKey`; el detalle de PostgreSQL se enmascara siempre porque el
 * valor es dato de la fila). El resto del mensaje queda visible: un error sin
 * detalle no es diagnosticable.
 */
export function redactErrorMessage(message: string, settings: CredentialRedactionSettings): string {
  if (!settings.hideCredentials) return message;

  const redactFreeText = (text: string): string =>
    text
      .replace(
        PG_KEY_DETAIL,
        (_match, prefix: string, suffix: string) => `${prefix}${REDACTED_VALUE}${suffix}`,
      )
      .replace(JSON_PAIR_IN_TEXT, (match, key: string, separator: string) =>
        isSensitiveKey(key) ? `"${key}"${separator}"${REDACTED_VALUE}"` : match,
      )
      .replace(PAIR_IN_TEXT, (pair, key: string) =>
        isSensitiveKey(key) ? `${key}=${REDACTED_VALUE}` : pair,
      )
      .replace(HEADER_PAIR_IN_TEXT, (match, key: string, separator: string) =>
        isSensitiveKey(key) ? `${key}${separator}${REDACTED_VALUE}` : match,
      );

  let result = "";
  let lastIndex = 0;
  const urlPattern = new RegExp(URL_IN_TEXT.source, URL_IN_TEXT.flags);
  let match: RegExpExecArray | null;
  while ((match = urlPattern.exec(message)) !== null) {
    result += redactFreeText(message.slice(lastIndex, match.index));
    result += redactUrl(match[0], settings);
    lastIndex = match.index + match[0].length;
  }
  result += redactFreeText(message.slice(lastIndex));
  return result;
}

/**
 * Redacción con contexto de clave: bajo clave sensible (o forzado, o sin clave
 * como escalares sueltos y bind-values) enmascara; bajo clave no sensible
 * preserva el valor con su tipo. Los objetos siempre evalúan sus propias claves.
 */
function redactWithKey(
  node: unknown,
  key: string | undefined,
  forced: boolean,
  seen: WeakSet<object>,
): unknown {
  if (node === null || node === undefined) return node;
  if (typeof node !== "object") {
    return forced || key === undefined || isSensitiveKey(key) ? REDACTED_VALUE : node;
  }
  if (seen.has(node)) return REDACTED_VALUE;
  seen.add(node);
  let out: unknown;
  if (Array.isArray(node)) {
    const childForced = forced || (key !== undefined && isSensitiveKey(key));
    // Los items heredan la clave del array: `{ids:[1,2]}` se preserva, los
    // bind-values top-level (sin clave) y `{passwords:[...]}` se enmascaran.
    out = node.map((item) => redactWithKey(item, key, childForced, seen));
  } else {
    out = Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([k, nested]) => [
        k,
        forced || isSensitiveKey(k)
          ? redactWithKey(nested, k, true, seen)
          : redactWithKey(nested, k, false, seen),
      ]),
    );
  }
  seen.delete(node);
  return out;
}

export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  return redactWithKey(value, undefined, false, seen);
}

function redactRecordValues(
  record: Record<string, unknown> | undefined,
): Record<string, string> | undefined {
  if (!record) return undefined;
  return Object.fromEntries(Object.keys(record).map((key) => [key, REDACTED_VALUE]));
}

export function redactApiRequest<T extends ApiRequest>(
  request: T,
  settings: CredentialRedactionSettings,
): T {
  if (!settings.hideCredentials) return request;
  // Override por request: `redact: false` muestra esta llamada sin enmascarar.
  // La bandera es interna del plugin y se elimina de la proyección.
  if ((request as { redact?: unknown }).redact === false) {
    // La bandera es interna: se omite la clave (delete sobre copia superficial)
    // en vez de desestructurarla y silenciar el descarte con `void`.
    const rest = { ...(request as T & { redact?: unknown }) };
    delete (rest as { redact?: unknown }).redact;
    return rest as T;
  }

  const options = settings.hideCredentialsOptions;
  return {
    ...request,
    url: redactUrl(request.url, settings),
    headers: options.headers ? redactRecordValues(request.headers) : request.headers,
    body: options.body ? redactValue(request.body) : request.body,
    qs: options.query ? redactRecordValues(request.qs) : request.qs,
    auth:
      options.auth && request.auth
        ? (redactRecordValues(
            request.auth as unknown as Record<string, unknown>,
          ) as ApiRequest["auth"])
        : request.auth,
    expect: request.expect === undefined ? undefined : redactValue(request.expect),
  } as T;
}

export function redactApiResponse(
  response: ApiResponse | null,
  settings: CredentialRedactionSettings,
): ApiResponse | null {
  if (!response || !settings.hideCredentials) return response;

  const options = settings.hideCredentialsOptions;
  return {
    ...response,
    headers: options.headers
      ? (redactRecordValues(response.headers) as Record<string, string>)
      : response.headers,
    body: options.body ? redactValue(response.body) : response.body,
    cookies: options.headers
      ? response.cookies?.map((cookie) => ({ ...cookie, value: REDACTED_VALUE }))
      : response.cookies,
    // Los attempts son registros planos por intento: se les quita `attempts`
    // anidados porque la respuesta final se incluye a sí misma en el array
    // (ciclo directo → recursión infinita) y no aportan nada un nivel abajo.
    attempts: response.attempts?.map((attempt) => {
      // Copia plana sin `attempts` anidados: la respuesta con `attempts` adjuntos
      // no debe recursar al redactar un intento.
      const flat = { ...attempt };
      delete (flat as { attempts?: unknown }).attempts;
      return redactApiResponse(flat as ApiResponse, settings) as ApiResponse;
    }),
  };
}
