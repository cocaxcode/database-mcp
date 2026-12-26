import type { DatabaseDriver } from './interface.js'
import type { QueryResult, SslMode } from '../lib/types.js'

type PgResult = unknown[] & { count?: number; columns?: Array<{ name: string }> }

interface PgClient {
  unsafe: (sql: string, params?: unknown[], options?: { simple?: boolean }) => Promise<PgResult>
  begin: (mode: string, fn: (tx: PgClient) => Promise<PgResult>) => Promise<PgResult>
}

export class PostgresAdapter implements DatabaseDriver {
  readonly type = 'postgresql' as const
  private sql: unknown = null
  private connected = false
  private readonly dsn?: string
  private readonly ssl?: SslMode
  private readonly config?: {
    host: string
    port: number
    database: string
    user: string
    password: string
  }

  constructor(options: { dsn?: string; host?: string; port?: number; database?: string; user?: string; password?: string; ssl?: SslMode }) {
    this.dsn = options.dsn
    this.ssl = options.ssl
    if (!options.dsn && options.host) {
      this.config = {
        host: options.host,
        port: options.port ?? 5432,
        database: options.database ?? 'postgres',
        user: options.user ?? 'postgres',
        password: options.password ?? '',
      }
    }
  }

  async connect(): Promise<void> {
    let postgres: unknown
    try {
      postgres = await import('postgres')
    } catch {
      throw new Error(
        'Driver PostgreSQL no disponible. Instala postgres: npm install postgres',
      )
    }

    const pgFn = typeof postgres === 'function'
      ? postgres
      : (postgres as { default: unknown }).default

    const sslOpt = postgresSslOption(this.ssl)
    if (this.dsn) {
      this.sql = (pgFn as (dsn: string, options?: object) => unknown)(this.dsn, sslOpt === undefined ? undefined : { ssl: sslOpt })
    } else if (this.config) {
      this.sql = (pgFn as (options: object) => unknown)({
        host: this.config.host,
        port: this.config.port,
        database: this.config.database,
        username: this.config.user,
        password: this.config.password,
        ...(sslOpt === undefined ? {} : { ssl: sslOpt }),
      })
    } else {
      throw new Error('PostgreSQL requiere DSN o campos de conexion (host, database, user)')
    }

    // Test connection — clean up on failure
    try {
      await (this.sql as { unsafe: (sql: string) => Promise<unknown> }).unsafe('SELECT 1')
      this.connected = true
    } catch (e) {
      await (this.sql as { end: () => Promise<void> }).end().catch(() => {})
      this.sql = null
      throw e
    }
  }

  async disconnect(): Promise<void> {
    if (this.sql) {
      await (this.sql as { end: () => Promise<void> }).end()
      this.sql = null
      this.connected = false
    }
  }

  isConnected(): boolean {
    return this.connected
  }

  async execute(sql: string, params?: unknown[]): Promise<QueryResult> {
    return this.run((pg) => pg.unsafe(sql, params))
  }

  async executeReadOnly(sql: string, params?: unknown[]): Promise<QueryResult> {
    // simple: false usa el protocolo extendido, que admite una sola sentencia:
    // asi un `COMMIT; DELETE ...` no puede salirse de la transaccion.
    return this.run((pg) => pg.begin('read only', (tx) => tx.unsafe(sql, params ?? [], { simple: false })))
  }

  private async run(query: (pg: PgClient) => Promise<PgResult>): Promise<QueryResult> {
    if (!this.sql) {
      throw new Error('No hay conexion PostgreSQL activa')
    }

    const start = performance.now()
    const pg = this.sql as PgClient

    try {
      const result = await query(pg)
      const executionTimeMs = Math.round(performance.now() - start)

      const rows = Array.isArray(result) ? result as Record<string, unknown>[] : []
      const columns = rows.length > 0 ? Object.keys(rows[0]) : (result.columns?.map((c) => c.name) ?? [])

      return {
        columns,
        rows,
        rowCount: rows.length,
        affectedRows: result.count,
        executionTimeMs,
      }
    } catch (error) {
      const executionTimeMs = Math.round(performance.now() - start)
      const message = error instanceof Error ? error.message : String(error)
      // Detect connection-level errors and mark as disconnected
      if (message.includes('CONNECTION') || message.includes('connection') || message.includes('ECONNREFUSED') || message.includes('ENOTFOUND')) {
        this.connected = false
      }
      throw new Error(`Error SQL (${executionTimeMs}ms): ${message}`)
    }
  }
}

/** Traduce el modo SSL a la opcion `ssl` de postgres.js. undefined = respetar DSN/defecto. */
export function postgresSslOption(ssl?: SslMode): false | 'require' | 'verify-full' | undefined {
  if (!ssl) return undefined
  if (ssl === 'disable') return false
  return ssl
}
