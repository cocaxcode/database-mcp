# Changelog

## 0.3.11

### Security

- Update vulnerable dependencies (npm audit).

## 0.3.10

### Security

- MySQL: read queries now also set the session to read-only, so implicitly committing statements (DDL, GRANT...) are rejected by the server.
- MySQL: queries containing executable comments (`/*! */`, `/*M! */`) are never classified as reads (optimizer hints `/*+ */` still work).
- Classifier: every lexical variant must classify as a read; handles nested comments, tagged dollar quotes and `E''` strings (PostgreSQL), Tcl-style parameters (SQLite) and ASCII-only `--` delimiters (MySQL).
- SQLite: read queries run as a single prepared statement.
- Reported by Vladislav (@vldvr).

## 0.3.9

### Security

- PostgreSQL and MySQL read queries (`execute_query`, `explain_query`) now run inside an engine-level read-only transaction, as defense in depth. `execute_mutation` is unchanged.
- MySQL: DDL statements commit implicitly, so for DDL the SQL classifier remains the safeguard.

## 0.3.8

### Added

- SSL/TLS option for PostgreSQL and MySQL connections: `ssl` = `disable` | `require` | `verify-full` in `conn_create` and `conn_set` (works with DSN or individual fields, no need to rewrite the DSN or expose the password).

### Fixed

- `conn_set` on the active connection now closes it so connection changes (host, password, ssl...) apply on the next query.

## 0.3.7

### Security

- Harden read-only SQL classification and reject stacked statements in query/explain tools.
- Restrict read-only PRAGMA statements to a known-safe allowlist.
- Reject SELECT INTO and data-modifying CTE/EXPLAIN queries in read paths.
- SQL lexing is now engine-aware (PostgreSQL dollar quotes and E'' strings, MySQL `#`, `/*! */`, `/*M! */` comments and backslash escapes, SQLite brackets); input is rejected if any plausible interpretation contains more than one statement.
- `EXPLAIN` is only treated as a read when it wraps SELECT/WITH/VALUES/TABLE.
- SQLite read queries run with `PRAGMA query_only` enabled as defense in depth.
- MySQL driver: `multipleStatements` is forced off and DSNs enabling it are rejected.
- Fix: `PRAGMA` read statements no longer get a `LIMIT` appended by `execute_query`.
- Add regression coverage for read-only safeguards.

Read-only mode is an application-level safeguard, not a SQL sandbox. Use database credentials restricted to SELECT for untrusted queries; SQL functions can have side effects.

## 0.3.4

### Docs

- README polish: renamed `Token Optimization` → `Compression modes` and `Native vs MCP` → `Native alternatives`. Added a connector link from the first section to the second and a note explaining the difference between the two savings tables (extrapolated 100-row result vs real-world 5-row query). Fixed table name inconsistency (`blog` → `blog_posts`) and replaced the schema-context note with one that highlights MCP-only features (connection groups, rollback snapshots, history, MCP Resources, dump/restore).

## 0.3.3

### Docs

- "Native vs MCP" section: added upfront TL;DR line (78-96% savings vs raw psql) and a new "Uses MCP?" column in the comparison table to make at a glance which rows are native and which go through the MCP.

## 0.3.2

### Docs

- Added **"Native vs MCP: real token cost"** section to the README with a concrete comparison table (psql raw vs full/normal/minimal/only_columns) based on a measured real-world query. Clarifies why `inspect_last_query` is especially valuable for SQL (no DB CPU re-cost, no re-triggered side-effects on RETURNING).

## 0.3.1

### Fixed

- `explain_query` and other queries from the postgres driver no longer include a cosmetic `"affectedRows": null` field in the compressed output. The compressor now filters both `undefined` and `null` values.

## 0.3.0

### Added

- **Response compression for `execute_query` / `execute_mutation` / `explain_query`**: four new optional parameters to reduce AI context consumption by 60-95%.
  - `verbosity: 'minimal' | 'normal' | 'full'` (default `'normal'`).
    - `minimal` — only `rowCount`, `executionTimeMs`, `affectedRows`, and preview of the first row. Ideal for INSERT/UPDATE confirmation, COUNT queries, polling. Saves ~90-95% tokens.
    - `normal` (default) — full rows but each CELL truncated to `max_cell_bytes` bytes. Preserves table structure; truncated cells get a trailing `…(+NB)` marker. Saves ~60-80% tokens on tables with large columns (content, HTML, JSON).
    - `full` — entire result untouched. Same shape as pre-0.3 releases.
  - `only_columns: string[]` — client-side column projection. Useful when the SQL already returned extra columns you don't want in the response.
  - `max_cell_bytes: number` — max bytes per cell for `'normal'` (default 500).
  - `max_rows_in_response: number` — cap rows returned to the agent beyond the SQL LIMIT.
- **`include_schema_context: boolean`** on `execute_query` (default true, false for `'minimal'`). Skip the schema trail when you already know it.
- **New tool `inspect_last_query`** — recovers the full, uncompressed result of a previous query via `call_id`. Does NOT re-execute the SQL, preserving DB load and side-effects. Ring buffer of 20 results + disk persistence at `~/.database-mcp/last-queries/` with 1h TTL.

### Changed

- `execute_query` / `execute_mutation` / `explain_query` responses now include `call_id` and may include `rows_truncated`, `cells_truncated`, `hint`, `tokens_saved_estimate` when `'normal'` or `'minimal'`. `rowCount`, `columns`, `rows`, `executionTimeMs`, `affectedRows` are preserved for backward compatibility. Pass `verbosity: 'full'` to get the exact pre-0.3 shape.
- `result-formatter.ts` global 25KB truncation replaced with per-cell byte limit — preserves structure and row count instead of cutting trailing rows blindly.

### Internal

- New modules: `utils/compress-query.ts`, `services/query-cache.ts`, `tools/inspect.ts`, `lib/query-schemas.ts`.
- 56 new tests (157 total, all passing).
- No new runtime dependencies.
