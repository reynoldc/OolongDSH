/**
 * SQLite schema for the symbol index (one database per workspace).
 *
 * Everything is a *syntax-level candidate*: a base clause is stored as written
 * (`name` + `qualifier`), and is resolved against `symbols` only at query time,
 * so an unresolved or ambiguous parent stays visible instead of being guessed.
 *
 * @module @local/dsh-search-index/symbols/schema
 */
import {DatabaseSync} from 'node:sqlite';

/** Bump when the table layout changes; an older database is rebuilt, never migrated in place. */
export const SCHEMA_VERSION = 1;

export const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,            -- workspace-relative, forward slashes
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  hash TEXT NOT NULL,                   -- sha1 of the raw bytes
  status TEXT NOT NULL,                 -- ok | skipped | failed
  reason TEXT NOT NULL DEFAULT '',      -- skip / failure reason
  error_count INTEGER NOT NULL DEFAULT 0,
  error_lines TEXT NOT NULL DEFAULT '', -- first few parser ERROR lines, comma separated
  encoding_issue INTEGER NOT NULL DEFAULT 0,
  parsed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                   -- class | struct | enum
  name TEXT NOT NULL,
  qname TEXT NOT NULL,
  namespace TEXT NOT NULL DEFAULT '',
  parent TEXT NOT NULL DEFAULT '',      -- enclosing type for nested types
  line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  is_template INTEGER NOT NULL DEFAULT 0,
  has_body_marker INTEGER NOT NULL DEFAULT 0,
  condition TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_symbols_file ON symbols(file_id);
CREATE INDEX IF NOT EXISTS ix_symbols_name ON symbols(name);
CREATE INDEX IF NOT EXISTS ix_symbols_qname ON symbols(qname);
CREATE TABLE IF NOT EXISTS bases (
  id INTEGER PRIMARY KEY,
  symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  raw TEXT NOT NULL,
  name TEXT NOT NULL,
  qualifier TEXT NOT NULL DEFAULT '',
  access TEXT NOT NULL DEFAULT '',
  is_virtual INTEGER NOT NULL DEFAULT 0,
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bases_symbol ON bases(symbol_id);
CREATE INDEX IF NOT EXISTS ix_bases_name ON bases(name);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY,
  symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                   -- method | property
  name TEXT NOT NULL,
  signature TEXT NOT NULL,
  param_count INTEGER NOT NULL DEFAULT -1,
  is_virtual INTEGER NOT NULL DEFAULT 0,
  is_override INTEGER NOT NULL DEFAULT 0,
  is_final INTEGER NOT NULL DEFAULT 0,
  is_static INTEGER NOT NULL DEFAULT 0,
  is_const INTEGER NOT NULL DEFAULT 0,
  is_pure INTEGER NOT NULL DEFAULT 0,
  has_body INTEGER NOT NULL DEFAULT 0,
  line INTEGER NOT NULL,
  condition TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_members_symbol ON members(symbol_id);
CREATE INDEX IF NOT EXISTS ix_members_name ON members(name);
CREATE TABLE IF NOT EXISTS macro_tags (
  id INTEGER PRIMARY KEY,
  symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '',
  keys TEXT NOT NULL DEFAULT '',        -- space separated specifier keys, wrapped in spaces: " Blueprintable Category "
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_tags_symbol ON macro_tags(symbol_id);
CREATE INDEX IF NOT EXISTS ix_tags_member ON macro_tags(member_id);
CREATE INDEX IF NOT EXISTS ix_tags_kind ON macro_tags(kind);
`;

/** Open a connection with the pragmas every user of the database needs. */
export function openDatabase(file, {readonly = false} = {}) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  if (readonly) db.exec('PRAGMA query_only = 1');
  else db.exec('PRAGMA foreign_keys = ON');
  return db;
}

export function createSchema(db) {
  db.exec(DDL);
  db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
}

export function readMetaTable(db) {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM meta').all()) out[row.key] = row.value;
  return out;
}
