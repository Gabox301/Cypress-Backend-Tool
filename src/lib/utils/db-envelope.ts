/**
 * #5 (S3): fallo serializable de `db:query`. La tarea NUNCA rechaza: el reject
 * de una tarea Cypress no puede entregarse a un reject handler del Chainable
 * (`then(fn, options)` interpreta el segundo callback como `options` y lo
 * descarta), así que el detalle de pg se escapaba crudo y sin envolver. El
 * envelope deja el desenlace en el valor resuelto, que el browser inspecciona.
 *
 * Contrato pg-free compartido por el handler Node (`tasks.ts`), el comando del
 * browser (`query.ts`) y los tests: importar este módulo nunca arrastra `pg` al
 * bundle del browser.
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
export function dbQueryFailure(err: unknown): DbQueryFailure {
  return { ok: false, code: pgErrorCode(err), message: pgErrorMessage(err) };
}
