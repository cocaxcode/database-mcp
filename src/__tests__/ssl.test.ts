import { describe, it, expect } from 'vitest'
import { postgresSslOption } from '../drivers/postgres.js'
import { mysqlSslOption } from '../drivers/mysql.js'
import { resolveDriver } from '../drivers/registry.js'

describe('SSL options', () => {
  it('postgres: maps modes', () => {
    expect(postgresSslOption(undefined)).toBeUndefined()
    expect(postgresSslOption('disable')).toBe(false)
    expect(postgresSslOption('require')).toBe('require')
    expect(postgresSslOption('verify-full')).toBe('verify-full')
  })
  it('mysql: maps modes', () => {
    expect(mysqlSslOption(undefined)).toBeUndefined()
    expect(mysqlSslOption('disable')).toBeUndefined()
    expect(mysqlSslOption('require')).toEqual({ rejectUnauthorized: false })
    expect(mysqlSslOption('verify-full')).toEqual({ rejectUnauthorized: true })
  })
  it('registry passes ssl to drivers', () => {
    const base = { name: 'x', mode: 'read-only' as const, group: 'g', createdAt: '', updatedAt: '', host: 'h', ssl: 'require' as const }
    const pg = resolveDriver({ ...base, type: 'postgresql' }) as unknown as { ssl?: string }
    const my = resolveDriver({ ...base, type: 'mysql' }) as unknown as { ssl?: string }
    expect(pg.ssl).toBe('require')
    expect(my.ssl).toBe('require')
  })
})
