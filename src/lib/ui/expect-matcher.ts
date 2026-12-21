export type MatchStatus = "match" | "mismatch" | "nullish" | null;

export interface ExpectSummary {
  match: number;
  mismatch: number;
  nullish: number;
}

export interface ExpectResult {
  statuses: MatchStatus[];
  summary: ExpectSummary;
}

/**
 * Comparación profunda de igualdad entre dos valores.
 * CICLOS: co-inductiva por pares (un par ya visitado se asume igual) para no
 * desbordar la pila con respuestas circulares. `NaN` equivale a `NaN` (como
 * `expect(NaN).to.eq(NaN)` en Chai) y se soportan `Date`/`RegExp`/`Map`/`Set`.
 */
export function deepEqual(
  a: unknown,
  b: unknown,
  seen: WeakMap<object, WeakSet<object>> = new WeakMap(),
): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a !== "object") {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;

  if (a instanceof Date || b instanceof Date) {
    if (!(a instanceof Date) || !(b instanceof Date)) return false;
    const tA = a.getTime();
    const tB = b.getTime();
    return tA === tB || (Number.isNaN(tA) && Number.isNaN(tB));
  }

  if (a instanceof RegExp || b instanceof RegExp) {
    return (
      a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags
    );
  }

  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    const restB = [...b.entries()];
    for (const [kA, vA] of a.entries()) {
      const idx = restB.findIndex(([kB, vB]) => deepEqual(kA, kB, seen) && deepEqual(vA, vB, seen));
      if (idx === -1) return false;
      restB.splice(idx, 1);
    }
    return true;
  }

  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    const restB = [...b.values()];
    for (const vA of a.values()) {
      const idx = restB.findIndex((vB) => deepEqual(vA, vB, seen));
      if (idx === -1) return false;
      restB.splice(idx, 1);
    }
    return true;
  }

  let pair = seen.get(objA);
  if (pair?.has(objB)) return true;
  if (!pair) {
    pair = new WeakSet();
    seen.set(objA, pair);
  }
  pair.add(objB);

  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i], seen)) return false;
    }
    return true;
  }

  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);

  if (keysA.length !== keysB.length) return false;

  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
    if (!deepEqual(objA[k], objB[k], seen)) return false;
  }

  return true;
}

/**
 * Comprueba si una ruta existe dentro de un objeto/array.
 */
export function hasPath(obj: unknown, path: (string | number)[]): boolean {
  if (obj === null || obj === undefined) return false;
  if (path.length === 0) return true;

  let curr: unknown = obj;
  for (const segment of path) {
    if (curr === null || curr === undefined || typeof curr !== "object") return false;
    if (!(segment in (curr as Record<string, unknown>))) return false;
    curr = (curr as Record<string, unknown>)[segment as string];
  }
  return true;
}

/**
 * Obtiene el valor en una ruta dentro de un objeto/array.
 */
export function getPath(obj: unknown, path: (string | number)[]): unknown {
  if (obj === null || obj === undefined) return undefined;
  if (path.length === 0) return obj;

  let curr: unknown = obj;
  for (const segment of path) {
    if (curr === null || curr === undefined || typeof curr !== "object") return undefined;
    curr = (curr as Record<string, unknown>)[segment as string];
  }
  return curr;
}

interface StackItem {
  depth: number;
  key?: string;
  index?: number;
  isArray?: boolean;
}

/**
 * Analiza un JSON formateado línea por línea y evalúa el estado de coincidencia
 * contra el objeto/valor `expected`.
 */
export function computeJsonLineStatuses(
  formattedData: string,
  rawData: unknown,
  expected: unknown,
): ExpectResult {
  const lines = formattedData.split("\n");
  const statuses: MatchStatus[] = Array.from({ length: lines.length }, () => null);
  const summary: ExpectSummary = { match: 0, mismatch: 0, nullish: 0 };

  if (expected === undefined || expected === "") {
    return { statuses, summary };
  }

  // Si data es un valor escalar directo (una sola línea)
  // Amarillo solo si el valor REAL es null/undefined (no por expected)
  if (lines.length === 1 && (typeof rawData !== "object" || rawData === null)) {
    if (rawData === null || rawData === undefined) {
      statuses[0] = "nullish";
      summary.nullish++;
    } else if (deepEqual(rawData, expected)) {
      statuses[0] = "match";
      summary.match++;
    } else {
      statuses[0] = "mismatch";
      summary.mismatch++;
    }
    return { statuses, summary };
  }

  const stack: StackItem[] = [];
  // Unidad de indentación detectada de la primera línea indentada (el plugin
  // formatea con 2 espacios, pero no se asume: soporta 4 espacios o tabs).
  let indentUnit = 2;
  for (const ln of lines) {
    const m = ln.match(/^(\s+)\S/);
    if (m?.[1]) {
      indentUnit = m[1].length;
      break;
    }
  }
  if (!(indentUnit > 0)) indentUnit = 2;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed === "{" || trimmed === "[") {
      if (trimmed === "{") {
        stack.push({ depth: 0, isArray: false });
      } else if (trimmed === "[") {
        stack.push({ depth: 0, isArray: true, index: 0 });
      }
      continue;
    }

    const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
    const depth = Math.floor(indent / indentUnit);

    // Ajustar stack al nivel de profundidad actual
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top === undefined || top.depth < depth) break;
      const popped = stack.pop();
      const parent = stack[stack.length - 1];
      // Si cerramos un elemento dentro de un array contenedor, incrementar el índice del array
      if (parent && parent.isArray && popped && !popped.isArray) {
        const parentIndex = parent.index;
        if (parentIndex !== undefined) {
          parent.index = parentIndex + 1;
        }
      }
    }

    // Líneas de cierre
    if (trimmed === "}" || trimmed === "}," || trimmed === "]" || trimmed === "],") {
      continue;
    }

    // Comprobar si es clave de objeto: "key": value
    const keyMatch = line.match(/^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.*)$/);
    if (keyMatch) {
      const key = keyMatch[1];
      const rawRest = keyMatch[2];
      if (key === undefined || rawRest === undefined) continue;
      const rest = rawRest.trim();

      const currentPath: (string | number)[] = [];
      for (const item of stack) {
        if (item.key !== undefined) currentPath.push(item.key);
        else if (item.index !== undefined) currentPath.push(item.index);
      }
      currentPath.push(key);

      if (rest.startsWith("{")) {
        stack.push({ depth, key, isArray: false });
        if (hasPath(expected, currentPath)) {
          const actVal = getPath(rawData, currentPath);
          if (actVal === null || actVal === undefined) {
            statuses[i] = "nullish";
            summary.nullish++;
          } else {
            const expVal = getPath(expected, currentPath);
            if (expVal !== null && expVal !== undefined && typeof expVal !== "object") {
              statuses[i] = "mismatch";
              summary.mismatch++;
            }
          }
        }
      } else if (rest.startsWith("[")) {
        stack.push({ depth, key, isArray: true, index: 0 });
        if (hasPath(expected, currentPath)) {
          const actVal = getPath(rawData, currentPath);
          if (actVal === null || actVal === undefined) {
            statuses[i] = "nullish";
            summary.nullish++;
          } else {
            const expVal = getPath(expected, currentPath);
            if (expVal !== null && expVal !== undefined && !Array.isArray(expVal)) {
              statuses[i] = "mismatch";
              summary.mismatch++;
            }
          }
        }
      } else {
        // Valor escalar — amarillo solo si el valor REAL es null/undefined
        if (hasPath(expected, currentPath)) {
          const expVal = getPath(expected, currentPath);
          const actVal = getPath(rawData, currentPath);

          if (actVal === null || actVal === undefined) {
            statuses[i] = "nullish";
            summary.nullish++;
          } else if (deepEqual(actVal, expVal)) {
            statuses[i] = "match";
            summary.match++;
          } else {
            statuses[i] = "mismatch";
            summary.mismatch++;
          }
        }
      }
      continue;
    }

    // Elementos de array escalar (sin clave): e.g. "valor", 123, true
    const arrItem = stack[stack.length - 1];
    if (arrItem?.isArray) {
      const currentIndex = arrItem.index ?? 0;

      const currentPath: (string | number)[] = [];
      for (const item of stack) {
        if (item.key !== undefined) currentPath.push(item.key);
        else if (item.index !== undefined && item !== arrItem) currentPath.push(item.index);
      }
      currentPath.push(currentIndex);

      if (trimmed.startsWith("{")) {
        stack.push({ depth, isArray: false, index: currentIndex });
      } else if (trimmed.startsWith("[")) {
        stack.push({ depth, isArray: true, index: 0 });
      } else {
        // Elemento escalar en array — amarillo solo si valor REAL es null/undefined
        if (hasPath(expected, currentPath)) {
          const expVal = getPath(expected, currentPath);
          const actVal = getPath(rawData, currentPath);

          if (actVal === null || actVal === undefined) {
            statuses[i] = "nullish";
            summary.nullish++;
          } else if (deepEqual(actVal, expVal)) {
            statuses[i] = "match";
            summary.match++;
          } else {
            statuses[i] = "mismatch";
            summary.mismatch++;
          }
        }
        arrItem.index = currentIndex + 1;
      }
    }
  }

  return { statuses, summary };
}
