import { describe, it, expect, vi } from 'vitest'
import { PostgresAdapter } from '../drivers/postgres.js'
import { MySQLAdapter } from '../drivers/mysql.js'
import { executeRead } from '../services/query-executor.js'

describe('transaccion de solo lectura del motor', () => {
  it('PostgreSQL lee dentro de BEGIN READ ONLY con protocolo extendido', async () => {
    const unsafe = vi.fn().mockResolvedValue([])
    const begin = vi.fn((_mode: string, fn: (tx: unknown) => unknown) => fn({ unsafe }))
    const driver = new PostgresAdapter({ host: 'x' })
    Object.assign(driver, { sql: { begin } })

    await executeRead(driver, 'SELECT 1')

    expect(begin).toHaveBeenCalledWith('read only', expect.any(Function))
    expect(unsafe).toHaveBeenCalledWith('SELECT 1 LIMIT 100', [], { simple: false })
  })

  it('MySQL deshace la transaccion y encola las mutaciones concurrentes', async () => {
    const log: string[] = []
    const run = async (sql: string) => {
      log.push(sql)
      return [[], []]
    }
    const driver = new MySQLAdapter({ host: 'x' })
    Object.assign(driver, { connection: { query: run, execute: run } })

    await Promise.all([executeRead(driver, 'SELECT 1'), driver.execute('DELETE FROM t')])

    expect(log).toEqual([
      expect.stringContaining('SHOW SESSION VARIABLES'),
      'SET SESSION TRANSACTION READ ONLY',
      'START TRANSACTION READ ONLY',
      'SELECT 1 LIMIT 100',
      'ROLLBACK',
      'SET SESSION TRANSACTION READ WRITE',
      'DELETE FROM t',
    ])
  })
})
