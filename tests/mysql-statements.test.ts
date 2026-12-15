import { expect, test } from 'vitest'
import { statements } from '../src/main/db/mysql-statements'

test('skips empty statements, keeps MySQL executable comments, handles hash and dash comments', () => {
  expect([...statements(';; /* ; */; -- ;\n ; # ;\n ; /*!80000 SELECT 1 */;SELECT 3--2;')]).toEqual(
    ['/*!80000 SELECT 1 */;', 'SELECT 3--2;']
  )
})

test('honors escapes, doubled quotes, identifiers and embedded semicolons', () => {
  const first = "SELECT 'a\\';b', \"x;\"\"y\", `a;``b`, 'a;''z';"
  expect([...statements(first + '\nSELECT 1; # ;')]).toEqual([first, 'SELECT 1;'])
})

test('reads the active escape mode at each boundary', () => {
  let mode = false
  const batch = statements(
    "SET sql_mode='NO_BACKSLASH_ESCAPES';SELECT 'a\\'; SELECT 2;",
    () => mode
  )
  expect(batch.next().value).toBe("SET sql_mode='NO_BACKSLASH_ESCAPES';")
  mode = true
  expect([...batch]).toEqual(["SELECT 'a\\';", 'SELECT 2;'])
})

test('supports MySQL DELIMITER directives for stored routines and triggers', () => {
  const script = `
    DELIMITER $$
    CREATE PROCEDURE demo()
    BEGIN
      SELECT 'a;b';
      SELECT 2;
    END$$
    DELIMITER ;
    CALL demo();
  `
  expect([...statements(script)]).toEqual([
    "CREATE PROCEDURE demo()\n    BEGIN\n      SELECT 'a;b';\n      SELECT 2;\n    END",
    'CALL demo();'
  ])
})
