import type { SqlType } from "../lib/types.js";

/**
 * Dialecto usado para tokenizar. El lexico cambia entre motores ($tag$ es una
 * comilla en PostgreSQL pero un parametro con nombre en SQLite; [x] es un
 * identificador solo en SQLite; el backslash escapa solo en MySQL), asi que
 * tokenizar con las reglas de otro motor permite esconder sentencias.
 */
export type SqlDialect = "postgresql" | "mysql" | "sqlite";

/** Reglas lexicas concretas con las que se tokeniza una variante del SQL. */
interface LexOptions {
  dollar: boolean; // $tag$...$tag$ (PostgreSQL)
  bracket: boolean; // [identificador] (SQLite)
  backslash: boolean; // \\ escapa dentro de strings (MySQL, E'' de PostgreSQL)
  mysqlComments: boolean; // # es comentario, "--" exige espacio y /*! ... */ es SQL ejecutable
  nested?: boolean; // los comentarios de bloque anidan (PostgreSQL)
  eStrings?: boolean; // \\ escapa solo en E'...' (PostgreSQL con standard_conforming_strings)
  tclParams?: boolean; // $nombre(...) es un unico parametro (SQLite)
}

/**
 * Variantes de tokenizado a considerar. Hay configuraciones del servidor que no podemos
 * ver (standard_conforming_strings, NO_BACKSLASH_ESCAPES, E'...'), asi que para cada motor
 * se prueban todas las lecturas plausibles y basta que UNA vea varias sentencias para
 * rechazar. Sin dialecto conocido se prueban las de todos los motores.
 */
function lexVariants(dialect?: SqlDialect): LexOptions[] {
  const pg: LexOptions[] = [
    { dollar: true, bracket: false, backslash: false, mysqlComments: false },
    { dollar: true, bracket: false, backslash: true, mysqlComments: false },
    { dollar: true, bracket: false, backslash: false, mysqlComments: false, nested: true, eStrings: true },
  ];
  const my: LexOptions[] = [
    { dollar: false, bracket: false, backslash: true, mysqlComments: true },
    { dollar: false, bracket: false, backslash: false, mysqlComments: true },
  ];
  const lite: LexOptions[] = [
    { dollar: false, bracket: true, backslash: false, mysqlComments: false },
    { dollar: false, bracket: true, backslash: false, mysqlComments: false, tclParams: true },
  ];
  if (dialect === "postgresql") return pg;
  if (dialect === "mysql") return my;
  if (dialect === "sqlite") return lite;
  return [...pg, ...my, ...lite];
}

/**
 * Sustituye comentarios y literales (strings, identificadores entrecomillados,
 * dollar-quoting de PostgreSQL) por marcadores vacios, de forma que el analisis
 * posterior solo vea la estructura real de la sentencia.
 * Un string o comentario sin cerrar se descarta hasta el final (conservador).
 */
function stripLiteralsAndComments(sql: string, opts: LexOptions): string {
  let out = "";
  let i = 0;
  let inExecComment = false;
  const n = sql.length;

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    // Comentario de linea: en MySQL "--" exige un espacio/control despues y "#" tambien comenta
    const dashComment =
      c === "-" && next === "-" && (!opts.mysqlComments || i + 2 >= n || /[ \x00-\x1f]/.test(sql[i + 2]));
    if (dashComment || (opts.mysqlComments && c === "#")) {
      while (i < n && sql[i] !== "\n") i++;
      out += " ";
      continue;
    }
    // MySQL: /*! ... */ y /*!NNNNN ... */ se ejecutan como SQL; se conserva el contenido
    if (opts.mysqlComments && c === "/" && next === "*" && (sql[i + 2] === "!" || (sql[i + 2] === "M" && sql[i + 3] === "!"))) {
      i += sql[i + 2] === "M" ? 4 : 3;
      while (i < n && /[0-9]/.test(sql[i])) i++;
      inExecComment = true;
      out += " ";
      continue;
    }
    if (inExecComment && c === "*" && next === "/") {
      inExecComment = false;
      i += 2;
      out += " ";
      continue;
    }
    // Comentario de bloque
    if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else if (opts.nested && sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else {
          i++;
        }
      }
      out += " ";
      continue;
    }
    // SQLite bracket-quoted identifiers end at the first closing bracket.
    if (c === "[" && opts.bracket) {
      const end = sql.indexOf("]", i + 1);
      i = end === -1 ? n : end + 1;
      out += "[]";
      continue;
    }
    // Strings e identificadores entrecomillados ('' "" ``), con comilla duplicada como escape
    if (c === "'" || c === '"' || c === "`") {
      const escapes =
        opts.backslash ||
        (opts.eStrings === true && c === "'" && /(^|[^A-Za-z0-9_$\u0080-\uFFFF])[Ee]$/.test(sql.slice(Math.max(0, i - 2), i)));
      i++;
      while (i < n) {
        if (escapes && c !== "`" && sql[i] === "\\") {
          i += 2;
          continue;
        }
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
    // Dollar quotes cannot start inside an unquoted identifier (which may contain $).
    // Include non-ASCII identifier characters so SQLite aliases cannot hide statements.
    if (opts.dollar && c === "$" && (i === 0 || !/[A-Za-z0-9_$\u0080-\uFFFF]/.test(sql[i - 1]))) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        out += "''";
        continue;
      }
    }

    if (opts.tclParams && (c === "$" || c === "@" || c === ":" || c === "#")) {
      const param = sql.slice(i).match(/^.(?:[A-Za-z0-9_$\u0080-\uFFFF]|::)+\([^)\s]*\)/);
      if (param) {
        i += param[0].length;
        out += "?";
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
export function hasMultipleStatements(sql: string, dialect?: SqlDialect): boolean {
  return lexVariants(dialect).some((opts) =>
    stripLiteralsAndComments(sql, opts)
      .trim()
      .replace(/;+\s*$/, "")
      .includes(";"),
  );
}

const DML_PATTERN =
  /\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|ATTACH|DETACH|VACUUM|REINDEX|COPY)\b|\bREPLACE\b(?!\s*\()/i;
const FUNCTION_CALL_PATTERN = /\b(TRUNCATE|INSERT|REPLACE)\s*\(/gi;
const EXPLAIN_OPTIONS =
  /^\s*EXPLAIN(?:\s*\([^)]*\)|\s+(?:ANALYZE|ANALYSE|VERBOSE|EXTENDED|PARTITIONS|QUERY\s+PLAN|FORMAT\s*=?\s*\w+))*\s*/i;

/** EXPLAIN solo se considera lectura si envuelve SELECT, WITH, VALUES, TABLE o una lectura entre parentesis. */
function explainWrapsRead(cleaned: string): boolean {
  const rest = cleaned.replace(EXPLAIN_OPTIONS, "");
  const m = rest.match(/^\(*\s*(\w+)/);
  return m !== null && ["SELECT", "WITH", "VALUES", "TABLE"].includes(m[1].toUpperCase());
}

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
export function classifySql(sql: string, dialect?: SqlDialect): SqlType {
  const variants = lexVariants(dialect).map((o) => stripLiteralsAndComments(sql, o));
  const types = variants.map((v) => classifyVariant(sql, v, variants, dialect));
  if (types.includes("ddl")) return "ddl";
  if (!types.every((t) => t === "read")) return "write";
  // MySQL/MariaDB ejecutan o ignoran /*! ... */ segun la version del servidor, que no conocemos:
  // una consulta con comentarios ejecutables nunca se considera lectura.
  if ((dialect === undefined || dialect === "mysql") && /\/\*M?!/.test(sql)) return "write";
  return "read";
}

function classifyVariant(sql: string, cleaned: string, variants: string[], dialect?: SqlDialect): SqlType {
  // Con dialecto desconocido, una palabra peligrosa visible para cualquier motor cuenta.
  const matchesAny = (re: RegExp, ignoreFunctionCalls = false) =>
    variants.some((v) => re.test(ignoreFunctionCalls ? v.replace(FUNCTION_CALL_PATTERN, " ") : v));

  // Extraer primera palabra significativa
  const trimmed = cleaned.trim();
  const match = trimmed.match(/^(\w+)/i);
  if (!match) return "write"; // conservador

  const keyword = match[1].toUpperCase();

  // DDL
  const ddlKeywords = ["CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME"];
  if (ddlKeywords.includes(keyword)) return "ddl";

  // Varias sentencias: nunca se consideran lectura
  if (hasMultipleStatements(sql, dialect)) return "write";

  // PRAGMA: solo lectura si no asigna ni usa argumentos que modifiquen estado
  if (keyword === "PRAGMA") return variants.every((v) => classifyPragma(v) === "read") ? "read" : "write";

  // WITH (CTE) / EXPLAIN — pueden envolver DML (EXPLAIN ANALYZE ejecuta la sentencia)
  if (keyword === "WITH" || keyword === "EXPLAIN") {
    // EXPLAIN: lista permitida de lo que puede envolver (ANALYZE ejecuta de verdad la sentencia).
    // Una lista de denegacion se queda corta (REFRESH MATERIALIZED VIEW, EXECUTE, DECLARE, CALL...).
    if (keyword === "EXPLAIN" && !variants.every(explainWrapsRead)) return "write";
    // Las funciones TRUNCATE(), INSERT() y REPLACE() de MySQL no son DML.
    if (matchesAny(DML_PATTERN, true) || matchesAny(INTO_PATTERN)) return "write";
    return "read";
  }

  // Read
  const readKeywords = ["SELECT", "SHOW", "DESCRIBE", "DESC"];
  if (readKeywords.includes(keyword)) {
    // SELECT ... INTO crea tablas (PG/SQL Server) o escribe ficheros (MySQL)
    if (matchesAny(INTO_PATTERN)) return "write";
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
