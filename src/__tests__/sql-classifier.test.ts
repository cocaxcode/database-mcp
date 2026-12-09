import { describe, it, expect } from 'vitest'
import { classifySql } from '../utils/sql-classifier.js'

describe('classifySql', () => {
  it('clasifica SELECT como read', () => {
    expect(classifySql('SELECT * FROM users')).toBe('read')
  })

  it('clasifica SELECT con subquery como read', () => {
    expect(classifySql('SELECT * FROM users WHERE id IN (SELECT user_id FROM orders)')).toBe('read')
  })

  it('clasifica INSERT como write', () => {
    expect(classifySql('INSERT INTO users (name) VALUES ($1)')).toBe('write')
  })

  it('clasifica UPDATE como write', () => {
    expect(classifySql('UPDATE users SET name = $1 WHERE id = $2')).toBe('write')
  })

  it('clasifica DELETE como write', () => {
    expect(classifySql('DELETE FROM users WHERE id = 1')).toBe('write')
  })

  it('clasifica CREATE TABLE como ddl', () => {
    expect(classifySql('CREATE TABLE test (id INTEGER)')).toBe('ddl')
  })

  it('clasifica DROP TABLE como ddl', () => {
    expect(classifySql('DROP TABLE test')).toBe('ddl')
  })

  it('clasifica ALTER TABLE como ddl', () => {
    expect(classifySql('ALTER TABLE test ADD COLUMN name TEXT')).toBe('ddl')
  })

  it('ignora comentarios de linea', () => {
    expect(classifySql('-- comentario\nSELECT * FROM users')).toBe('read')
  })

  it('ignora comentarios de bloque', () => {
    expect(classifySql('/* comment */ SELECT * FROM users')).toBe('read')
  })

  it('clasifica SHOW como read', () => {
    expect(classifySql('SHOW TABLES')).toBe('read')
  })

  it('clasifica WITH (CTE) como read', () => {
    expect(classifySql('WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe('read')
  })

  it('clasifica PRAGMA como read', () => {
    expect(classifySql('PRAGMA table_info("users")')).toBe('read')
  })

  it('clasifica TRUNCATE como ddl', () => {
    expect(classifySql('TRUNCATE TABLE users')).toBe('ddl')
  })

  it('default conservador a write', () => {
    expect(classifySql('CALL some_procedure()')).toBe('write')
  })

  it('maneja SQL vacio como write', () => {
    expect(classifySql('')).toBe('write')
  })

  describe('read-only bypass hardening', () => {
    it('rechaza multiples sentencias aunque empiecen por SELECT', () => {
      expect(classifySql("SELECT 1; UPDATE t SET a = 1")).toBe('write')
      expect(classifySql('SELECT 1; DROP TABLE t')).toBe('write')
      expect(classifySql('SHOW TABLES; DELETE FROM t')).toBe('write')
      expect(classifySql('SELECT 1;\n-- x\nINSERT INTO t VALUES (1)')).toBe('write')
    })

    it('acepta una sola sentencia con punto y coma final', () => {
      expect(classifySql('SELECT 1;')).toBe('read')
      expect(classifySql('SELECT 1;  -- fin')).toBe('read')
    })

    it('ignora punto y coma dentro de strings y comentarios', () => {
      expect(classifySql("SELECT ';' AS x")).toBe('read')
      expect(classifySql("SELECT 'it''s; ok' AS x")).toBe('read')
      expect(classifySql('SELECT 1 /* a; b */')).toBe('read')
    })

    it('no se deja engañar por strings que ocultan sentencias', () => {
      expect(classifySql("SELECT 'a'; UPDATE t SET a = 1; SELECT 'b'")).toBe('write')
    })

    it('PRAGMA que modifica estado es write', () => {
      expect(classifySql('PRAGMA user_version = 42')).toBe('write')
      expect(classifySql('PRAGMA user_version(42)')).toBe('write')
      expect(classifySql('PRAGMA journal_mode(wal)')).toBe('write')
      expect(classifySql('PRAGMA writable_schema = 1')).toBe('write')
      expect(classifySql('PRAGMA foreign_keys = OFF')).toBe('write')
    })

    it('PRAGMA de solo lectura sigue siendo read', () => {
      expect(classifySql('PRAGMA table_info(users)')).toBe('read')
      expect(classifySql('PRAGMA index_list("users")')).toBe('read')
      expect(classifySql('PRAGMA foreign_key_list(users)')).toBe('read')
      expect(classifySql('PRAGMA user_version')).toBe('read')
      expect(classifySql('PRAGMA main.table_info(users)')).toBe('read')
    })

    it('SELECT ... INTO crea tablas o ficheros: write', () => {
      expect(classifySql('SELECT * INTO copia FROM users')).toBe('write')
      expect(classifySql("SELECT * FROM users INTO OUTFILE '/tmp/x'")).toBe('write')
    })

    it('EXPLAIN ANALYZE de DML es write', () => {
      expect(classifySql('EXPLAIN ANALYZE DELETE FROM users')).toBe('write')
      expect(classifySql('EXPLAIN SELECT * FROM users')).toBe('read')
    })

    it('CTE con DML sigue siendo write', () => {
      expect(classifySql('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d')).toBe('write')
    })

    it('no se deja evadir con saltos de linea, comentarios o dollar-quoting', () => {
      expect(classifySql('SELECT 1\n;\nUPDATE t SET a = 1')).toBe('write')
      expect(classifySql('SELECT/**/1;/**/DELETE FROM t')).toBe('write')
      expect(classifySql('select 1 ; update t set a = 1')).toBe('write')
      expect(classifySql('SELECT $$;$$; DROP TABLE t')).toBe('write')
      expect(classifySql("SELECT 'a\\'; DELETE FROM t; --'")).toBe('write')
      expect(classifySql('SELECT "a;b" FROM t')).toBe('read')
    })

    it('no marca como write funciones legitimas', () => {
      expect(classifySql("SELECT REPLACE(name, 'a', 'b') FROM users")).toBe('read')
      expect(classifySql('SELECT updated_at, deleted_at FROM users')).toBe('read')
    })
  })
})
