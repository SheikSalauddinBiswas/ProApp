// Idempotent schema setup. Safe to run on every cold start and safe to
// run manually in the Neon SQL editor (see db/schema.sql, same statements).
// There are no seed/demo accounts: the first admin is created through the
// first-run setup flow, and a partial unique index then permanently locks
// setup by allowing only one admin row to ever exist.
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS lines (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     floor TEXT NOT NULL DEFAULT '',
     style TEXT NOT NULL DEFAULT '',
     manpower INTEGER NOT NULL DEFAULT 0,
     target_hr NUMERIC NOT NULL DEFAULT 0,
     smv NUMERIC,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS lines_name_lower_idx ON lines (lower(name))`,
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     login_id TEXT NOT NULL,
     name TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('admin', 'officer')),
     pin_hash TEXT NOT NULL,
     designation TEXT NOT NULL DEFAULT '',
     phone TEXT NOT NULL DEFAULT '',
     line_id TEXT REFERENCES lines(id) ON DELETE SET NULL,
     active BOOLEAN NOT NULL DEFAULT true,
     failed_login_count INTEGER NOT NULL DEFAULT 0,
     locked_until TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_login_id_lower_idx ON users (lower(login_id))`,
  // First-admin setup locks permanently: at most one admin row can exist.
  `CREATE UNIQUE INDEX IF NOT EXISTS users_one_admin_idx ON users (role) WHERE role = 'admin'`,
  // One officer per line (a line's officer is derived from users.line_id).
  `CREATE UNIQUE INDEX IF NOT EXISTS users_one_officer_per_line_idx
     ON users (line_id) WHERE role = 'officer' AND line_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     token_hash TEXT NOT NULL UNIQUE,
     expires_at TIMESTAMPTZ NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`,
  `CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at)`,
  // line_name / owner_name are snapshots so reports survive line/officer
  // deletion (line_id/officer_id become NULL, only admin can then edit).
  // `fields` holds the exact module form values the frontend renders;
  // the extracted columns make reporting/filtering queryable in SQL.
  `CREATE TABLE IF NOT EXISTS entries (
     id TEXT PRIMARY KEY,
     module TEXT NOT NULL CHECK (module IN ('summary', 'line', 'hourly', 'smv', 'quality')),
     line_id TEXT REFERENCES lines(id) ON DELETE SET NULL,
     line_name TEXT NOT NULL DEFAULT '',
     officer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
     owner_name TEXT NOT NULL DEFAULT '',
     entry_date DATE NOT NULL,
     shift TEXT NOT NULL DEFAULT 'General Shift',
     fields JSONB NOT NULL DEFAULT '{}'::jsonb,
     style TEXT,
     buyer TEXT,
     target_qty NUMERIC,
     output_qty NUMERIC,
     manpower NUMERIC,
     target_hr NUMERIC,
     hour_label TEXT,
     achievement NUMERIC,
     smv NUMERIC,
     loss_category TEXT,
     loss_minutes NUMERIC,
     checked_qty NUMERIC,
     defects NUMERIC,
     rework_qty NUMERIC,
     top_defect TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS entries_module_date_idx ON entries (module, entry_date)`,
  `CREATE INDEX IF NOT EXISTS entries_line_idx ON entries (line_id)`,
  `CREATE INDEX IF NOT EXISTS entries_officer_idx ON entries (officer_id)`,
];

let schemaPromise = null;

export function ensureSchema(db) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      for (const statement of SCHEMA_STATEMENTS) {
        await db.query(statement, []);
      }
    })().catch((err) => {
      schemaPromise = null; // allow a later request to retry
      throw err;
    });
  }
  return schemaPromise;
}

// Test hook: forget the memoised promise between mocked-DB tests.
export function resetSchemaMemo() {
  schemaPromise = null;
}
