import { describe, it, expect } from 'vitest'
import { classifySql, hasMultipleStatements } from '../utils/sql-classifier.js'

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

    it('ignora keywords y punto y coma dentro de identificadores SQLite entre corchetes', () => {
      expect(classifySql('SELECT [into] FROM users', 'sqlite')).toBe('read')
      expect(classifySql('WITH c AS (SELECT [delete] FROM users) SELECT * FROM c', 'sqlite')).toBe('read')
      expect(hasMultipleStatements('SELECT [a;b] FROM users', 'sqlite')).toBe(false)
      expect(classifySql('SELECT [into]; DELETE FROM users', 'sqlite')).toBe('write')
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

    it.each(['x', 'x1', '_', 'é', 'x$'])('no inicia dollar quotes dentro del identificador %s', (identifier) => {
      const sql = `SELECT 1 AS ${identifier}$$; DELETE FROM users; SELECT 1 AS y$$`
      expect(hasMultipleStatements(sql)).toBe(true)
      expect(classifySql(sql)).toBe('write')
    })

    it('mantiene dollar quotes separados de identificadores', () => {
      expect(hasMultipleStatements('SELECT $$; DELETE FROM users;$$', 'postgresql')).toBe(false)
      expect(classifySql('SELECT ($tag$; INTO; DELETE$tag$)', 'postgresql')).toBe('read')
    })

    describe('lexico dependiente del dialecto', () => {
      const payloads = [
        'SELECT $a$; DELETE FROM users; SELECT $a$',
        'SELECT 1 WHERE $a$ IS NULL; DELETE FROM users; SELECT $a$',
        'SELECT $x_1$; DELETE FROM users; SELECT $x_1$',
        'SELECT $$; DELETE FROM users; SELECT $$',
      ]

      it.each(payloads)('SQLite y MySQL no tratan $tag$ como comillas: %s', (sql) => {
        expect(hasMultipleStatements(sql, 'sqlite')).toBe(true)
        expect(classifySql(sql, 'sqlite')).toBe('write')
        expect(hasMultipleStatements(sql, 'mysql')).toBe(true)
        expect(classifySql(sql, 'mysql')).toBe('write')
      })

      it.each(payloads)('sin dialecto se asume el peor caso: %s', (sql) => {
        expect(hasMultipleStatements(sql)).toBe(true)
        expect(classifySql(sql)).toBe('write')
      })

      it('PostgreSQL sigue entendiendo dollar quotes reales', () => {
        expect(hasMultipleStatements('SELECT $a$; DELETE FROM users;$a$', 'postgresql')).toBe(false)
        expect(classifySql('SELECT $a$; DELETE FROM users;$a$', 'postgresql')).toBe('read')
      })

      it('MySQL entiende el escape con backslash dentro de strings', () => {
        const sql = "SELECT '\\''; DELETE FROM users; SELECT ''''"
        expect(hasMultipleStatements(sql, 'mysql')).toBe(true)
      })

      it.each([
        "SELECT E'\\''; DELETE FROM users; SELECT E'\\''",
        "SELECT e'\\'' ; DROP TABLE users; SELECT '",
        "SELECT '\\''; DELETE FROM users; SELECT ''''",
      ])('PostgreSQL: E-strings y standard_conforming_strings=off no ocultan sentencias: %s', (sql) => {
        expect(hasMultipleStatements(sql, 'postgresql')).toBe(true)
        expect(classifySql(sql, 'postgresql')).toBe('write')
      })

      it.each([
        "SELECT '\\'; DELETE FROM users; SELECT '\\'",
        "SELECT '\\''; DELETE FROM users; SELECT ''''",
      ])('MySQL con y sin NO_BACKSLASH_ESCAPES: %s', (sql) => {
        expect(hasMultipleStatements(sql, 'mysql')).toBe(true)
      })

      it('lecturas legitimas con backslash siguen siendo read', () => {
        expect(classifySql("SELECT 'a\\b' AS x", 'postgresql')).toBe('read')
        expect(classifySql("SELECT E'a\\nb' AS x", 'postgresql')).toBe('read')
        expect(classifySql("SELECT 'C:\\\\dir' AS x", 'mysql')).toBe('read')
      })

      it.each([
        "SELECT 1 /*!INTO OUTFILE '/tmp/x'*/",
        "SELECT 1 /*!50000 INTO DUMPFILE '/tmp/x' */",
        "SELECT 1 # '\n INTO OUTFILE '/tmp/x'",
      ])('MySQL: comentarios ejecutables y # no ocultan INTO OUTFILE: %s', (sql) => {
        expect(classifySql(sql, 'mysql')).toBe('write')
      })

      it.each([
        "SELECT 1 # '\n; DELETE FROM t",
        'SELECT 1--1; DELETE FROM t',
        'SELECT 1 /*! ; DELETE FROM t */',
      ])('MySQL: sentencias apiladas tras #, -- sin espacio o /*! */: %s', (sql) => {
        expect(hasMultipleStatements(sql, 'mysql')).toBe(true)
        expect(classifySql(sql, 'mysql')).toBe('write')
      })

      it('MySQL: comentarios legitimos siguen siendo lectura', () => {
        expect(classifySql('SELECT 1 -- nota\n', 'mysql')).toBe('read')
        expect(classifySql('SELECT 1 # nota', 'mysql')).toBe('read')
        // Los comentarios ejecutables se rechazan: su efecto depende de la version del servidor
        expect(classifySql('SELECT /*! SQL_NO_CACHE */ 1', 'mysql')).toBe('write')
        expect(classifySql('SELECT /*+ NO_CACHE */ 1', 'mysql')).toBe('read')
        expect(classifySql('SELECT 1 /* nota; con punto y coma */', 'mysql')).toBe('read')
      })

      it.each([
        "SELECT 1 /*M!100100 INTO OUTFILE '/tmp/x' */",
        'SELECT 1 /*M!100100 ; DROP TABLE t */',
      ])('MariaDB: /*M! ... */ es SQL ejecutable: %s', (sql) => {
        expect(classifySql(sql, 'mysql')).toBe('write')
      })

      it.each([
        'EXPLAIN ANALYZE REFRESH MATERIALIZED VIEW mv',
        'EXPLAIN (ANALYZE) REFRESH MATERIALIZED VIEW mv',
        'EXPLAIN ANALYZE EXECUTE p',
        'EXPLAIN ANALYZE DECLARE c CURSOR FOR SELECT 1',
        'EXPLAIN ANALYZE CALL proc()',
        'EXPLAIN ANALYZE INSERT INTO t VALUES (1)',
        'EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1',
      ])('EXPLAIN solo es lectura si envuelve SELECT/WITH/VALUES/TABLE: %s', (sql) => {
        expect(classifySql(sql, 'postgresql')).toBe('write')
      })

      it.each([
        'EXPLAIN SELECT * FROM t',
        'EXPLAIN ANALYZE SELECT * FROM t',
        'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM t',
        'EXPLAIN QUERY PLAN SELECT * FROM t',
        'EXPLAIN FORMAT=JSON SELECT * FROM t',
      ])('EXPLAIN de lecturas sigue siendo read: %s', (sql) => {
        expect(classifySql(sql)).not.toBe('ddl')
        expect(classifySql(sql, sql.includes('QUERY PLAN') ? 'sqlite' : sql.includes('FORMAT=') ? 'mysql' : 'postgresql')).toBe('read')
      })

      it('funciones TRUNCATE( e INSERT( dentro de lecturas no son DML', () => {
        expect(classifySql('WITH c AS (SELECT 1) SELECT TRUNCATE(1.5, 0)', 'mysql')).toBe('read')
        expect(classifySql("WITH c AS (SELECT 1) SELECT INSERT('abc', 1, 1, 'x')", 'mysql')).toBe('read')
        expect(classifySql('WITH d AS (INSERT INTO t(a) VALUES (1) RETURNING *) SELECT * FROM d', 'postgresql')).toBe('write')
      })

      it('# no es comentario en PostgreSQL (es un operador)', () => {
        expect(hasMultipleStatements("SELECT 1 # 2; DELETE FROM t", 'postgresql')).toBe(true)
      })

      it('los corchetes solo son identificadores en SQLite', () => {
        expect(hasMultipleStatements('SELECT [a;b] FROM users', 'sqlite')).toBe(false)
        expect(hasMultipleStatements('SELECT a[1]; DELETE FROM users; SELECT b[2]', 'postgresql')).toBe(true)
      })
    })

    it('no marca como write funciones legitimas', () => {
      expect(classifySql("SELECT REPLACE(name, 'a', 'b') FROM users")).toBe('read')
      expect(classifySql('SELECT updated_at, deleted_at FROM users')).toBe('read')
    })
  })
})
