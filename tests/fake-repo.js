// In-memory fake implementing the exact repo interface lib/handlers.js
// uses, including the unique constraints the real schema enforces.
export function createFakeRepo() {
  const users = new Map();
  const lines = new Map();
  const entries = new Map();
  const sessions = new Map(); // tokenHash -> {userId, expiresAt}

  const conflict = () => { const e = new Error("unique violation"); e.code = "23505"; throw e; };
  const clone = (o) => (o ? { ...o } : null);

  function checkUserUniques(candidate, exceptId = null) {
    for (const u of users.values()) {
      if (u.id === exceptId) continue;
      if (u.loginId.toLowerCase() === candidate.loginId.toLowerCase()) conflict();
      if (candidate.role === "admin" && u.role === "admin") conflict();
      if (candidate.role === "officer" && candidate.lineId && u.role === "officer" && u.lineId === candidate.lineId) conflict();
    }
  }

  return {
    _users: users, _lines: lines, _entries: entries, _sessions: sessions,

    async countAdmins() {
      return [...users.values()].filter((u) => u.role === "admin").length;
    },
    async createUser(u) {
      const user = { designation: "", phone: "", lineId: "", active: true, failedLoginCount: 0, lockedUntil: null, ...u };
      checkUserUniques(user);
      users.set(user.id, user);
      return clone(user);
    },
    async getUserByLoginId(loginId) {
      return clone([...users.values()].find((u) => u.loginId.toLowerCase() === String(loginId).toLowerCase()) || null);
    },
    async getUserById(id) { return clone(users.get(id) || null); },
    async listOfficers() {
      return [...users.values()].filter((u) => u.role === "officer").map(clone);
    },
    async updateUser(id, patch) {
      const user = users.get(id);
      if (!user) return null;
      const next = { ...user, ...patch };
      checkUserUniques(next, id);
      users.set(id, next);
      return clone(next);
    },
    async deleteUser(id) {
      users.delete(id);
      for (const [hash, s] of sessions) if (s.userId === id) sessions.delete(hash);
      for (const e of entries.values()) if (e.officerId === id) e.officerId = "";
    },
    async recordLoginFailure(id, lockedUntil) {
      const u = users.get(id);
      if (u) { u.failedLoginCount += 1; u.lockedUntil = lockedUntil; }
    },
    async resetLoginFailures(id) {
      const u = users.get(id);
      if (u) { u.failedLoginCount = 0; u.lockedUntil = null; }
    },
    async createSession(s) { sessions.set(s.tokenHash, { userId: s.userId, expiresAt: s.expiresAt }); },
    async getSessionUser(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s || s.expiresAt <= new Date()) return null;
      const u = users.get(s.userId);
      return u && u.active ? clone(u) : null;
    },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async deleteUserSessions(userId, exceptTokenHash = null) {
      for (const [hash, s] of sessions) {
        if (s.userId === userId && hash !== exceptTokenHash) sessions.delete(hash);
      }
    },

    async listLines() {
      return [...lines.values()].map((l) => ({
        ...l,
        officerId: ([...users.values()].find((u) => u.role === "officer" && u.lineId === l.id) || {}).id || "",
      }));
    },
    async getLine(id) {
      const all = await this.listLines();
      return all.find((l) => l.id === id) || null;
    },
    async createLine(line) {
      if ([...lines.values()].some((l) => l.name.toLowerCase() === line.name.toLowerCase())) conflict();
      lines.set(line.id, { ...line });
      return this.getLine(line.id);
    },
    async updateLine(id, data) {
      if ([...lines.values()].some((l) => l.id !== id && l.name.toLowerCase() === data.name.toLowerCase())) conflict();
      lines.set(id, { ...lines.get(id), ...data });
      return this.getLine(id);
    },
    async deleteLine(id) {
      lines.delete(id);
      for (const u of users.values()) if (u.lineId === id) u.lineId = "";
      for (const e of entries.values()) if (e.lineId === id) e.lineId = "";
    },
    async unassignOfficersFromLine(lineId, exceptUserId = null) {
      for (const u of users.values()) {
        if (u.role === "officer" && u.lineId === lineId && u.id !== exceptUserId) u.lineId = "";
      }
    },

    async listEntries(filters = {}) {
      return [...entries.values()]
        .filter((e) => !filters.module || e.module === filters.module)
        .filter((e) => !filters.date || e.date === filters.date)
        .filter((e) => !filters.shift || e.shift === filters.shift)
        .filter((e) => !filters.lineId || e.lineId === filters.lineId)
        .filter((e) => !filters.officerId || e.officerId === filters.officerId)
        .map((e) => ({
          ...e,
          lineName: (lines.get(e.lineId) || {}).name || e.lineName,
          officerName: (users.get(e.officerId) || {}).name || e.ownerName || "Admin",
        }));
    },
    async getEntry(id) {
      const all = await this.listEntries({});
      return all.find((e) => e.id === id) || null;
    },
    async createEntry(entry) {
      entries.set(entry.id, { ...entry });
      return this.getEntry(entry.id);
    },
    async updateEntry(id, entry) {
      entries.set(id, { ...entries.get(id), ...entry });
      return this.getEntry(id);
    },
    async deleteEntry(id) { entries.delete(id); },

    async stats() {
      return {
        lines: lines.size,
        officers: [...users.values()].filter((u) => u.role === "officer").length,
        entries: entries.size,
        totalOutput: [...entries.values()]
          .filter((e) => e.module === "summary")
          .reduce((a, e) => a + Number(e.fields.output || 0), 0),
      };
    },
  };
}
