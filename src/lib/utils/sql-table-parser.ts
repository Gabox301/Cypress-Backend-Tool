import { dbConnectionsGlobal } from "$lib/stores.svelte";

export function parseDatabase(connectionId: string | undefined): string {
  if (!connectionId) return "—";
  const conn = dbConnectionsGlobal.find((c) => c.id === connectionId);
  return conn?.database ?? "—";
}

export function stripCommentsAndStrings(sql: string): string {
  let result = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql.charAt(i);
    if (ch === "'") {
      i = readSingleQuoted(sql, i);
      result += " ";
      continue;
    }
    if (ch === '"') {
      const end = readDoubleQuoted(sql, i);
      result += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "$") {
      const end = readDollarQuoted(sql, i);
      if (end !== null) {
        i = end;
        result += " ";
        continue;
      }
    }
    if (ch === "-" && sql.charAt(i + 1) === "-") {
      i = readLineComment(sql, i);
      result += " ";
      continue;
    }
    if (ch === "/" && sql.charAt(i + 1) === "*") {
      i = readBlockComment(sql, i);
      result += " ";
      continue;
    }
    result += ch;
    i += 1;
  }
  return result;
}

function readSingleQuoted(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql.charAt(i) === "'") {
      if (sql.charAt(i + 1) === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function readDoubleQuoted(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql.charAt(i) === '"') {
      if (sql.charAt(i + 1) === '"') {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function readDollarQuoted(sql: string, start: number): number | null {
  const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(start));
  if (!tagMatch) return null;
  const delimiter = tagMatch[0];
  const bodyStart = start + delimiter.length;
  const closing = sql.indexOf(delimiter, bodyStart);
  return closing === -1 ? sql.length : closing + delimiter.length;
}

function readLineComment(sql: string, start: number): number {
  let i = start + 2;
  while (i < sql.length && sql.charAt(i) !== "\n" && sql.charAt(i) !== "\r") {
    i += 1;
  }
  return i;
}

function readBlockComment(sql: string, start: number): number {
  let i = start + 2;
  let depth = 1;
  while (i < sql.length && depth > 0) {
    if (sql.startsWith("/*", i)) {
      depth += 1;
      i += 2;
    } else if (sql.startsWith("*/", i)) {
      depth -= 1;
      i += 2;
    } else {
      i += 1;
    }
  }
  return i;
}

function skipWhitespace(sql: string, start: number): number {
  let i = start;
  while (i < sql.length && /\s/.test(sql.charAt(i))) {
    i += 1;
  }
  return i;
}

function matchKeyword(sql: string, start: number, keyword: string): number | null {
  const candidate = sql.slice(start, start + keyword.length);
  if (candidate.toUpperCase() !== keyword) return null;
  const next = sql.charAt(start + keyword.length);
  if (next !== "" && /[A-Za-z0-9_$]/.test(next)) return null;
  return start + keyword.length;
}

function findMatchingParen(sql: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < sql.length) {
    const ch = sql.charAt(i);
    if (ch === "'") {
      i = readSingleQuoted(sql, i);
      continue;
    }
    if (ch === '"') {
      i = readDoubleQuoted(sql, i);
      continue;
    }
    if (ch === "$") {
      const end = readDollarQuoted(sql, i);
      if (end !== null) {
        i = end;
        continue;
      }
    }
    if (ch === "-" && sql.charAt(i + 1) === "-") {
      i = readLineComment(sql, i);
      continue;
    }
    if (ch === "/" && sql.charAt(i + 1) === "*") {
      i = readBlockComment(sql, i);
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

export function removeCTE(sql: string): string {
  const leading = /^\s*WITH\b/i.exec(sql);
  if (!leading) return sql;
  let i = skipWhitespace(sql, leading[0].length);
  const recursiveEnd = matchKeyword(sql, i, "RECURSIVE");
  if (recursiveEnd !== null) {
    i = skipWhitespace(sql, recursiveEnd);
  }
  while (i < sql.length) {
    // Nombre del CTE: identificador simple o entrecomillado con comillas dobles
    const nameStart = i;
    if (sql.charAt(i) === '"') {
      i = readDoubleQuoted(sql, i);
    } else {
      while (i < sql.length && /[A-Za-z0-9_$]/.test(sql.charAt(i))) {
        i += 1;
      }
    }
    if (i === nameStart) return sql;
    i = skipWhitespace(sql, i);
    // Lista de columnas opcional: cte(a, b)
    if (sql.charAt(i) === "(") {
      const closeColumns = findMatchingParen(sql, i);
      if (closeColumns === -1) return sql;
      i = skipWhitespace(sql, closeColumns + 1);
    }
    // AS [NOT] MATERIALIZED (...)
    const asEnd = matchKeyword(sql, i, "AS");
    if (asEnd === null) return sql;
    i = skipWhitespace(sql, asEnd);
    const notEnd = matchKeyword(sql, i, "NOT");
    if (notEnd !== null) {
      i = skipWhitespace(sql, notEnd);
    }
    const materializedEnd = matchKeyword(sql, i, "MATERIALIZED");
    if (materializedEnd !== null) {
      i = skipWhitespace(sql, materializedEnd);
    }
    if (sql.charAt(i) !== "(") return sql;
    const closeBody = findMatchingParen(sql, i);
    if (closeBody === -1) return sql;
    i = skipWhitespace(sql, closeBody + 1);
    if (sql.charAt(i) === ",") {
      i = skipWhitespace(sql, i + 1);
      continue;
    }
    return sql.slice(i);
  }
  return sql;
}

export function normalizeIdentifier(identifier: string): string {
  // Divide por punto y toma la última parte (elimina esquema)
  const parts = identifier.split(".");
  let last = parts[parts.length - 1] ?? identifier;
  // Elimina espacios y caracteres de entrecomillado " ` [ ]
  last = last.trim();
  // Elimina comillas/corchetes del inicio y final de forma iterativa
  last = last.replace(/^["`[]+/, "").replace(/["`\]]+$/, "");
  // También maneja caso donde "users" queda con comillas internas ya eliminadas
  // Elimina cualquier comilla restante al inicio/final
  last = last.replace(/^["`]+|["`]+$/g, "");
  return last;
}

export function extractTables(sql: string): string[] {
  const stripped = stripCommentsAndStrings(sql);
  const withoutCTE = removeCTE(stripped);
  const regex = /(?:FROM|JOIN|INTO|UPDATE)\s+([^\s,;()]+)/gi;
  const seen = new Set<string>();
  const tables: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(withoutCTE)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    const normalized = normalizeIdentifier(raw);
    if (!normalized) continue;
    // Filtra palabras clave SQL que podrían capturarse incorrectamente
    if (/^(SELECT|WHERE|ON|SET|VALUES)$/i.test(normalized)) continue;
    const lower = normalized.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      tables.push(normalized);
    }
  }
  return tables;
}

export type SqlQueryType =
  | "SELECT"
  | "INSERT"
  | "UPDATE"
  | "DELETE"
  | "TRUNCATE"
  | "MERGE"
  | "CALL"
  | "UNKNOWN";

export function extractQueryType(sql: string): SqlQueryType {
  const stripped = stripCommentsAndStrings(sql);
  const withoutCTE = removeCTE(stripped).trim();
  const match = withoutCTE.match(/^\s*(SELECT|INSERT|UPDATE|DELETE|TRUNCATE|MERGE|CALL)\b/i);
  if (match && match[1]) {
    return match[1].toUpperCase() as SqlQueryType;
  }
  return "UNKNOWN";
}
