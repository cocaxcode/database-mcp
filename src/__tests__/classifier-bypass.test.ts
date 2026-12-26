import { describe, it, expect } from 'vitest'
import { classifySql } from '../utils/sql-classifier.js'
import { SQLiteAdapter } from '../drivers/sqlite.js'

describe('el clasificador no se deja enganar', () => {
  it.each([
    ['mysql', '/*!99999 SELECT */ DROP TABLE t'],
    ['mysql', '/*M! SELECT */ DROP TABLE t'],
    ['mysql', 'SELECT 1 /*!99999 ; */'],
    ['mysql', '/*!99999 SELECT */ GRANT ALL ON *.* TO x'],
    ['mysql', 'SELECT 1 --\u00a0; DROP TABLE t'],
    ['postgresql', "SELECT 1 /* /* */ ' */ ; DROP TABLE t --'"],
    ['postgresql', "SELECT $a1$ ' $a1$; DROP TABLE t --'"],
    ['postgresql', "SELECT E'\\'', '\\'; DROP TABLE t --'"],
    ['sqlite', "SELECT $a(') ; DROP TABLE t --'"],
  ] as const)('%s: %s', (dialect, sql) => {
    expect(classifySql(sql, dialect)).not.toBe('read')
  })

  it('SQLite solo ejecuta la primera sentencia y vuelve a permitir escrituras', async () => {
    const db = new SQLiteAdapter()
    await db.connect()
    await db.execute('CREATE TABLE t (id int)')
    await db.executeReadOnly('SELECT 1; PRAGMA query_only = 0; DROP TABLE t')
    await expect(db.executeReadOnly('DELETE FROM t')).rejects.toThrow()
    await db.execute('INSERT INTO t VALUES (1)')
    expect((await db.executeReadOnly('SELECT id FROM t')).rows).toEqual([{ id: 1 }])
    await db.disconnect()
  })
})
