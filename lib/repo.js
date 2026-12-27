// SQL repository over a tiny db adapter: db.query(text, params) -> rows[].
// Production adapter is Neon (lib/db.js); tests inject an in-memory fake
// implementing this same interface, so handlers never touch SQL directly.

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    loginId: row.login_id,
    name: row.name,
    role: row.role,
    pinHash: row.pin_hash,
    designation: row.designation || "",
    phone: row.phone || "",
    lineId: row.line_id || "",
    active: row.active !== false,
    failedLoginCount: Number(row.failed_login_count || 0),
    lockedUntil: row.locked_until ? new Date(row.locked_until) : null,
  };
}

function mapLine(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    floor: row.floor || "",
    style: row.style || "",
    manpower: Number(row.manpower || 0),
    targetHr: Number(row.target_hr || 0),
    smv: row.smv == null ? "" : Number(row.smv),
    officerId: row.officer_id || "",
  };
}

function mapEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    module: row.module,
    lineId: row.line_id || "",
    lineName: row.current_line_name || row.line_name || "",
    officerId: row.officer_id || "",
    officerName: row.current_owner_name || row.owner_name || "Admin",
    date: typeof row.entry_date === "string" ? row.entry_date : new Date(row.entry_date).toISOString().slice(0, 10),
    shift: row.shift,
    fields: typeof row.fields === "string" ? JSON.parse(row.fields) : (row.fields || {}),
  };
}

const USER_COLS = "id, login_id, name, role, pin_hash, designation, phone, line_id, active, failed_login_count, locked_until";
const LINE_SELECT = `SELECT l.id, l.name, l.floor, l.style, l.manpower, l.target_hr, l.smv,
  (SELECT u.id FROM users u WHERE u.role = 'officer' AND u.line_id = l.id LIMIT 1) AS officer_id
  FROM lines l`;
const ENTRY_SELECT = `SELECT e.*, e.entry_date::text AS entry_date,
  l.name AS current_line_name, u.name AS current_owner_name
  FROM entries e
  LEFT JOIN lines l ON l.id = e.line_id
  LEFT JOIN users u ON u.id = e.officer_id`;

function extractedColumns(fields) {
  const n = (v) => (v === "" || v == null ? null : Number(v));
  const t = (v) => (v == null || v === "" ? null : String(v));
  return [
    t(fields.style), t(fields.buyer), n(fields.target), n(fields.output),
    n(fields.manpower), n(fields.targetHr), t(fields.hour), n(fields.achievement),
    n(fields.smv), t(fields.lossCategory), n(fields.lossMinutes),
    n(fields.checked), n(fields.defects), n(fields.rework), t(fields.topDefect),
  ];
}

export function createRepo(db) {
  return {
    async countAdmins() {
      const rows = await db.query("SELECT count(*)::int AS c FROM users WHERE role = 'admin'", []);
      return Number(rows[0].c);
    },

    async createUser(u) {
      const rows = await db.query(
        `INSERT INTO users (id, login_id, name, role, pin_hash, designation, phone, line_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${USER_COLS}`,
        [u.id, u.loginId, u.name, u.role, u.pinHash, u.designation || "", u.phone || "", u.lineId || null],
      );
      return mapUser(rows[0]);
    },

    async getUserByLoginId(loginId) {
      const rows = await db.query(
        `SELECT ${USER_COLS} FROM users WHERE lower(login_id) = lower($1) LIMIT 1`,
        [loginId],
      );
      return mapUser(rows[0]);
    },

    async getUserById(id) {
      const rows = await db.query(`SELECT ${USER_COLS} FROM users WHERE id = $1 LIMIT 1`, [id]);
      return mapUser(rows[0]);
    },

    async listOfficers() {
      const rows = await db.query(
        `SELECT ${USER_COLS} FROM users WHERE role = 'officer' ORDER BY created_at ASC, name ASC`, [],
      );
      return rows.map(mapUser);
    },

    async updateUser(id, patch) {
      const sets = [];
      const params = [];
      const push = (col, value) => { params.push(value); sets.push(`${col} = $${params.length}`); };
      if (patch.loginId !== undefined) push("login_id", patch.loginId);
      if (patch.name !== undefined) push("name", patch.name);
      if (patch.designation !== undefined) push("designation", patch.designation);
      if (patch.phone !== undefined) push("phone", patch.phone);
      if (patch.lineId !== undefined) push("line_id", patch.lineId || null);
      if (patch.pinHash !== undefined) push("pin_hash", patch.pinHash);
      if (patch.active !== undefined) push("active", patch.active);
      if (!sets.length) return this.getUserById(id);
      params.push(id);
      const rows = await db.query(
        `UPDATE users SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING ${USER_COLS}`,
        params,
      );
      return mapUser(rows[0]);
    },

    async deleteUser(id) {
      await db.query("DELETE FROM users WHERE id = $1", [id]);
    },

    async recordLoginFailure(id, lockedUntil) {
      await db.query(
        `UPDATE users SET failed_login_count = failed_login_count + 1,
           locked_until = $2, updated_at = now() WHERE id = $1`,
        [id, lockedUntil],
      );
    },

    async resetLoginFailures(id) {
      await db.query(
        "UPDATE users SET failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE id = $1",
        [id],
      );
    },

    async createSession(s) {
      await db.query(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)",
        [s.id, s.userId, s.tokenHash, s.expiresAt],
      );
    },

    async getSessionUser(tokenHash) {
      const rows = await db.query(
        `SELECT ${USER_COLS.split(", ").map((c) => `u.${c}`).join(", ")}
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true LIMIT 1`,
        [tokenHash],
      );
      return mapUser(rows[0]);
    },

    async deleteSession(tokenHash) {
      await db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
    },

    async deleteUserSessions(userId, exceptTokenHash = null) {
      if (exceptTokenHash) {
        await db.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [userId, exceptTokenHash]);
      } else {
        await db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
      }
    },

    async listLines() {
      const rows = await db.query(`${LINE_SELECT} ORDER BY l.created_at ASC, l.name ASC`, []);
      return rows.map(mapLine);
    },

    async getLine(id) {
      const rows = await db.query(`${LINE_SELECT} WHERE l.id = $1 LIMIT 1`, [id]);
      return mapLine(rows[0]);
    },

    async createLine(line) {
      await db.query(
        `INSERT INTO lines (id, name, floor, style, manpower, target_hr, smv)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [line.id, line.name, line.floor, line.style, line.manpower, line.targetHr, line.smv],
      );
      return this.getLine(line.id);
    },

    async updateLine(id, data) {
      await db.query(
        `UPDATE lines SET name = $2, floor = $3, style = $4, manpower = $5,
           target_hr = $6, smv = $7, updated_at = now() WHERE id = $1`,
        [id, data.name, data.floor, data.style, data.manpower, data.targetHr, data.smv],
      );
      return this.getLine(id);
    },

    async deleteLine(id) {
      await db.query("DELETE FROM lines WHERE id = $1", [id]);
    },

    // One officer per line: clear any other officer from this line first.
    async unassignOfficersFromLine(lineId, exceptUserId = null) {
      if (exceptUserId) {
        await db.query(
          "UPDATE users SET line_id = NULL, updated_at = now() WHERE role = 'officer' AND line_id = $1 AND id <> $2",
          [lineId, exceptUserId],
        );
      } else {
        await db.query(
          "UPDATE users SET line_id = NULL, updated_at = now() WHERE role = 'officer' AND line_id = $1",
          [lineId],
        );
      }
    },

    async listEntries(filters = {}) {
      const where = [];
      const params = [];
      const add = (clause, value) => { params.push(value); where.push(clause.replace("?", `$${params.length}`)); };
      if (filters.module) add("e.module = ?", filters.module);
      if (filters.date) add("e.entry_date = ?", filters.date);
      if (filters.shift) add("e.shift = ?", filters.shift);
      if (filters.lineId) add("e.line_id = ?", filters.lineId);
      if (filters.officerId) add("e.officer_id = ?", filters.officerId);
      const limit = Math.min(Math.max(Number(filters.limit) || 2000, 1), 5000);
      params.push(limit);
      const rows = await db.query(
        `${ENTRY_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY e.entry_date ASC, e.created_at ASC LIMIT $${params.length}`,
        params,
      );
      return rows.map(mapEntry);
    },

    async getEntry(id) {
      const rows = await db.query(`${ENTRY_SELECT} WHERE e.id = $1 LIMIT 1`, [id]);
      return mapEntry(rows[0]);
    },

    async createEntry(entry) {
      const cols = extractedColumns(entry.fields);
      await db.query(
        `INSERT INTO entries (id, module, line_id, line_name, officer_id, owner_name,
           entry_date, shift, fields, style, buyer, target_qty, output_qty, manpower,
           target_hr, hour_label, achievement, smv, loss_category, loss_minutes,
           checked_qty, defects, rework_qty, top_defect)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
        [entry.id, entry.module, entry.lineId || null, entry.lineName || "",
         entry.officerId || null, entry.ownerName || "", entry.date, entry.shift,
         JSON.stringify(entry.fields), ...cols],
      );
      return this.getEntry(entry.id);
    },

    async updateEntry(id, entry) {
      const cols = extractedColumns(entry.fields);
      await db.query(
        `UPDATE entries SET line_id = $2, line_name = $3, officer_id = $4, owner_name = $5,
           entry_date = $6, shift = $7, fields = $8::jsonb, style = $9, buyer = $10,
           target_qty = $11, output_qty = $12, manpower = $13, target_hr = $14,
           hour_label = $15, achievement = $16, smv = $17, loss_category = $18,
           loss_minutes = $19, checked_qty = $20, defects = $21, rework_qty = $22,
           top_defect = $23, updated_at = now()
         WHERE id = $1`,
        [id, entry.lineId || null, entry.lineName || "", entry.officerId || null,
         entry.ownerName || "", entry.date, entry.shift, JSON.stringify(entry.fields), ...cols],
      );
      return this.getEntry(id);
    },

    async deleteEntry(id) {
      await db.query("DELETE FROM entries WHERE id = $1", [id]);
    },

    async stats() {
      const rows = await db.query(
        `SELECT
           (SELECT count(*)::int FROM lines) AS lines,
           (SELECT count(*)::int FROM users WHERE role = 'officer') AS officers,
           (SELECT count(*)::int FROM entries) AS entries,
           (SELECT coalesce(sum(output_qty), 0)::float8 FROM entries WHERE module = 'summary') AS total_output`,
        [],
      );
      const r = rows[0] || {};
      return {
        lines: Number(r.lines || 0),
        officers: Number(r.officers || 0),
        entries: Number(r.entries || 0),
        totalOutput: Number(r.total_output || 0),
      };
    },
  };
}
