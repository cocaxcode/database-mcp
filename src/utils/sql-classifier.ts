import type { SqlType } from "../lib/types.js";

/**
 * Sustituye comentarios y literales (strings, identificadores entrecomillados,
 * dollar-quoting de PostgreSQL) por marcadores vacios, de forma que el analisis
 * posterior solo vea la estructura real de la sentencia.
 * Un string o comentario sin cerrar se descarta hasta el final (conservador).
 */
function stripLiteralsAndComments(sql: string): string {
  let out = "";
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    // Comentario de linea
    if (c === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // Comentario de bloque
    if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      out += " ";
      continue;
    }
    // Strings e identificadores entrecomillados ('' "" ``), con comilla duplicada como escape
    if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < n) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      out += `${c}${c}`;
      continue;
    }
    // Dollar-quoting de PostgreSQL: $$...$$ o $tag$...$tag$
    if (c === "$") {
      const tag = sql.slice(i).match(/^\$[A-Za-z_]*\$/);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        out += "''";
        continue;
      }
    }

    out += c;
    i++;
  }

  return out;
}

/**
 * Devuelve true si el SQL contiene mas de una sentencia.
 * Un unico `;` final (con espacios o comentarios) no cuenta.
 */
export function hasMultipleStatements(sql: string): boolean {
  const cleaned = stripLiteralsAndComments(sql)
    .trim()
    .replace(/;+\s*$/, "");
  return cleaned.includes(";");
}

const DML_PATTERN =
  /\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|ATTACH|DETACH|VACUUM|REINDEX|COPY)\b|\bREPLACE\b(?!\s*\()/i;
const INTO_PATTERN = /\bINTO\b/i;

/** PRAGMAs de SQLite que aceptan un argumento (tabla/indice) y solo consultan. */
const READ_PRAGMAS_WITH_ARG = new Set([
  "table_info",
  "table_xinfo",
  "table_list",
  "index_list",
  "index_info",
  "index_xinfo",
  "foreign_key_list",
]);

/** PRAGMAs de SQLite sin argumento que solo consultan. */
const READ_PRAGMAS_BARE = new Set([
  "database_list",
  "collation_list",
  "function_list",
  "module_list",
  "pragma_list",
  "compile_options",
  "user_version",
  "schema_version",
  "page_count",
  "page_size",
  "encoding",
  "foreign_keys",
]);

function classifyPragma(cleaned: string): SqlType {
  const m = cleaned
    .trim()
    .match(/^PRAGMA\s+(?:\w+\.)?(\w+)\s*(?:\(([^)]*)\))?\s*;?$/i);
  if (!m) return "write";
  const name = m[1].toLowerCase();
  const hasArg = m[2] !== undefined;
  if (hasArg) return READ_PRAGMAS_WITH_ARG.has(name) ? "read" : "write";
  return READ_PRAGMAS_BARE.has(name) || READ_PRAGMAS_WITH_ARG.has(name)
    ? "read"
    : "write";
}

/**
 * Clasifica una sentencia SQL como read, write o ddl.
 * Elimina comentarios y strings antes de analizar.
 * Default conservador: "write" si no se puede determinar.
 * Cualquier entrada con mas de una sentencia que no sea DDL se considera "write"
 * para que un SELECT inicial no pueda arrastrar otras sentencias detras.
 */
export function classifySql(sql: string): SqlType {
  const cleaned = stripLiteralsAndComments(sql);

  // Extraer primera palabra significativa
  const trimmed = cleaned.trim();
  const match = trimmed.match(/^(\w+)/i);
  if (!match) return "write"; // conservador

  const keyword = match[1].toUpperCase();

  // DDL
  const ddlKeywords = ["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME"];
  if (ddlKeywords.includes(keyword)) return "ddl";

  // Varias sentencias: nunca se consideran lectura
  if (hasMultipleStatements(sql)) return "write";

  // PRAGMA: solo lectura si no asigna ni usa argumentos que modifiquen estado
  if (keyword === "PRAGMA") return classifyPragma(cleaned);

  // WITH (CTE) / EXPLAIN — pueden envolver DML (EXPLAIN ANALYZE ejecuta la sentencia)
  if (keyword === "WITH" || keyword === "EXPLAIN") {
    if (DML_PATTERN.test(cleaned) || INTO_PATTERN.test(cleaned)) return "write";
    return "read";
  }

  // Read
  const readKeywords = ["SELECT", "SHOW", "DESCRIBE", "DESC"];
  if (readKeywords.includes(keyword)) {
    // SELECT ... INTO crea tablas (PG/SQL Server) o escribe ficheros (MySQL)
    if (INTO_PATTERN.test(cleaned)) return "write";
    return "read";
  }

  // Write
  const writeKeywords = [
    "INSERT",
    "UPDATE",
    "DELETE",
    "REPLACE",
    "MERGE",
    "UPSERT",
  ];
  if (writeKeywords.includes(keyword)) return "write";

  // Default conservador
  return "write";
}
