import {
  canEditEntry, createSessionToken, hashPin, hashSessionToken, isValidPin,
  newId, serializeUser, timingSafeStringEqual, verifyPin,
} from "./auth.js";
import {
  HttpError, SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, clearSessionCookie,
  parseCookies, readBody, requireMethod, sendJson, sessionCookie, setCookie, wrap,
} from "./http.js";
import {
  MODULES, cleanProfile, validateEntryFields, validateEntryMeta,
  validateLineInput, validateLoginId,
} from "./validation.js";

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

// All authorization is decided here, on the server, for every route.
// The frontend only hides buttons; it is never trusted.
export function createHandlers({ repo, env = process.env, now = () => new Date(), ensureReady = async () => {} }) {
  async function currentUser(req) {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (!token) return null;
    return repo.getSessionUser(hashSessionToken(token));
  }

  async function requireUser(req) {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, "Login required.", "login_required");
    return user;
  }

  async function requireAdmin(req) {
    const user = await requireUser(req);
    if (user.role !== "admin") throw new HttpError(403, "Admin access only.", "admin_only");
    return user;
  }

  async function startSession(res, user) {
    const token = createSessionToken();
    const expiresAt = new Date(now().getTime() + SESSION_MAX_AGE_SECONDS * 1000);
    await repo.createSession({
      id: newId(), userId: user.id, tokenHash: hashSessionToken(token), expiresAt,
    });
    setCookie(res, sessionCookie(token, env));
    return token;
  }

  async function assignOfficerToLine(officerId, lineId) {
    if (lineId) {
      const line = await repo.getLine(lineId);
      if (!line) throw new HttpError(400, "Selected line does not exist.", "invalid_line");
      await repo.unassignOfficersFromLine(lineId, officerId);
    }
    return repo.updateUser(officerId, { lineId: lineId || "" });
  }

  const health = wrap(async (req, res) => {
    requireMethod(req, ["GET"]);
    await ensureReady();
    sendJson(res, 200, { ok: true, service: "proapp", database: "connected" });
  });

  const bootstrap = wrap(async (req, res) => {
    requireMethod(req, ["GET"]);
    await ensureReady();
    const [adminCount, user, lines, officers, entries] = await Promise.all([
      repo.countAdmins(), currentUser(req), repo.listLines(),
      repo.listOfficers(), repo.listEntries({}),
    ]);
    const isAdminUser = user && user.role === "admin";
    sendJson(res, 200, {
      ok: true,
      setupNeeded: adminCount === 0,
      setupCodeRequired: Boolean(env.ADMIN_SETUP_CODE),
      user: serializeUser(user, { includePhone: true }),
      lines,
      // Phone numbers are admin-only; public/officer views get name/code/line.
      officers: officers.map((o) => serializeUser(o, { includePhone: !!isAdminUser })),
      entries,
    });
  });

  const setupStatus = wrap(async (req, res) => {
    requireMethod(req, ["GET"]);
    await ensureReady();
    sendJson(res, 200, {
      ok: true,
      setupNeeded: (await repo.countAdmins()) === 0,
      setupCodeRequired: Boolean(env.ADMIN_SETUP_CODE),
    });
  });

  const setupAdmin = wrap(async (req, res) => {
    requireMethod(req, ["POST"]);
    await ensureReady();
    if ((await repo.countAdmins()) > 0) {
      throw new HttpError(409, "Admin setup is already complete and locked.", "setup_locked");
    }
    const body = readBody(req);
    if (env.ADMIN_SETUP_CODE && !timingSafeStringEqual(body.setupCode, env.ADMIN_SETUP_CODE)) {
      throw new HttpError(403, "Setup code is incorrect.", "invalid_setup_code");
    }
    const name = String(body.name || "Admin").trim().slice(0, 100) || "Admin";
    const loginId = validateLoginId(body.loginId || "admin");
    if (!isValidPin(body.pin)) throw new HttpError(400, "Admin PIN must be 4–6 digits.", "invalid_pin");
    let admin;
    try {
      admin = await repo.createUser({
        id: newId(), loginId, name, role: "admin",
        pinHash: await hashPin(body.pin), designation: "Admin", phone: "", lineId: "",
      });
    } catch (err) {
      // The one-admin unique index also lands here if two setups race.
      if (err && err.code === "23505") {
        throw new HttpError(409, "Admin setup is already complete and locked.", "setup_locked");
      }
      throw err;
    }
    await startSession(res, admin);
    sendJson(res, 201, { ok: true, user: serializeUser(admin, { includePhone: true }) });
  });

  const login = wrap(async (req, res) => {
    requireMethod(req, ["POST"]);
    await ensureReady();
    const body = readBody(req);
    const loginId = String(body.loginId || "").trim();
    const pin = String(body.pin || "");
    const user = loginId ? await repo.getUserByLoginId(loginId) : null;
    if (user && user.lockedUntil && user.lockedUntil > now()) {
      throw new HttpError(429, "Too many wrong PIN attempts. Try again later.", "login_locked");
    }
    const pinOk = user && user.active ? await verifyPin(pin, user.pinHash) : false;
    if (!pinOk) {
      if (user && user.active) {
        const failures = (user.failedLoginCount || 0) + 1;
        const lockedUntil = failures >= MAX_FAILED_LOGINS
          ? new Date(now().getTime() + LOCK_MINUTES * 60 * 1000) : null;
        await repo.recordLoginFailure(user.id, lockedUntil);
      }
      throw new HttpError(401, "Login ID or PIN is incorrect.", "invalid_login");
    }
    await repo.resetLoginFailures(user.id);
    await startSession(res, user);
    sendJson(res, 200, { ok: true, user: serializeUser(user, { includePhone: true }) });
  });

  const logout = wrap(async (req, res) => {
    requireMethod(req, ["POST"]);
    await ensureReady();
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) await repo.deleteSession(hashSessionToken(token));
    setCookie(res, clearSessionCookie(env));
    sendJson(res, 200, { ok: true });
  });

  const me = wrap(async (req, res) => {
    requireMethod(req, ["GET"]);
    await ensureReady();
    const user = await currentUser(req);
    sendJson(res, 200, { ok: true, user: serializeUser(user, { includePhone: true }) });
  });

  const changePin = wrap(async (req, res) => {
    requireMethod(req, ["POST"]);
    await ensureReady();
    const user = await requireUser(req);
    const body = readBody(req);
    if (!(await verifyPin(String(body.currentPin || ""), user.pinHash))) {
      throw new HttpError(401, "Current PIN is incorrect.", "invalid_current_pin");
    }
    if (!isValidPin(body.newPin)) throw new HttpError(400, "New PIN must be 4–6 digits.", "invalid_pin");
    await repo.updateUser(user.id, { pinHash: await hashPin(body.newPin) });
    const token = parseCookies(req)[SESSION_COOKIE];
    await repo.deleteUserSessions(user.id, token ? hashSessionToken(token) : null);
    sendJson(res, 200, { ok: true });
  });

  const updateProfile = wrap(async (req, res) => {
    requireMethod(req, ["PATCH", "PUT"]);
    await ensureReady();
    const user = await requireUser(req);
    const profile = cleanProfile(readBody(req));
    if (!profile.name) throw new HttpError(400, "Name is required.", "invalid_profile");
    const updated = await repo.updateUser(user.id, profile);
    sendJson(res, 200, { ok: true, user: serializeUser(updated, { includePhone: true }) });
  });

  const entries = wrap(async (req, res) => {
    await ensureReady();
    if (req.method === "GET") {
      // Public view-only reports.
      const q = req.query || {};
      const module = q.module && MODULES.includes(q.module) ? q.module : undefined;
      const list = await repo.listEntries({
        module, date: q.date, shift: q.shift, lineId: q.lineId, limit: q.limit,
      });
      return sendJson(res, 200, { ok: true, entries: list });
    }
    requireMethod(req, ["POST"]);
    const user = await requireUser(req);
    const body = readBody(req);
    const module = String(body.module || "");
    if (!MODULES.includes(module)) throw new HttpError(400, "Unknown module.", "invalid_module");
    const fields = validateEntryFields(module, body.fields);
    const meta = validateEntryMeta(body);

    let lineId; let officerId; let ownerName;
    if (user.role === "officer") {
      // Officers enter data only for their assigned line, as themselves.
      if (!user.lineId) throw new HttpError(403, "No line is assigned to you yet. Ask admin to assign a line.", "no_line_assigned");
      lineId = user.lineId;
      officerId = user.id;
      ownerName = user.name;
    } else {
      lineId = String(body.lineId || "");
      officerId = String(body.officerId || "");
      ownerName = user.name;
      if (officerId) {
        const officer = await repo.getUserById(officerId);
        if (!officer || officer.role !== "officer") {
          throw new HttpError(400, "Selected officer does not exist.", "invalid_officer");
        }
        ownerName = officer.name;
      }
    }
    const line = await repo.getLine(lineId);
    if (!line) throw new HttpError(400, "Selected line does not exist. Admin must create a line first.", "invalid_line");
    const entry = await repo.createEntry({
      id: newId(), module, lineId, lineName: line.name,
      officerId: officerId || "", ownerName, date: meta.date, shift: meta.shift, fields,
    });
    return sendJson(res, 201, { ok: true, entry });
  });

  const entryById = wrap(async (req, res) => {
    await ensureReady();
    const id = String((req.query && req.query.id) || "");
    const existing = await repo.getEntry(id);
    if (!existing) throw new HttpError(404, "Data entry not found.", "not_found");
    if (req.method === "GET") return sendJson(res, 200, { ok: true, entry: existing });
    requireMethod(req, ["PUT", "PATCH", "DELETE"]);
    const user = await requireUser(req);
    if (!canEditEntry(user, existing)) {
      throw new HttpError(403, "This is another officer's data — you can view it, but not edit or delete it.", "not_your_data");
    }
    if (req.method === "DELETE") {
      await repo.deleteEntry(id);
      return sendJson(res, 200, { ok: true });
    }
    const body = readBody(req);
    if (body.module && body.module !== existing.module) {
      throw new HttpError(400, "Module cannot be changed.", "invalid_module");
    }
    const fields = validateEntryFields(existing.module, body.fields);
    const meta = validateEntryMeta(body);
    let lineId = existing.lineId;
    let officerId = existing.officerId;
    let ownerName = existing.officerName;
    if (user.role === "officer") {
      if (body.lineId && body.lineId !== existing.lineId) {
        throw new HttpError(403, "Officers cannot move data to another line.", "not_your_data");
      }
      if (body.officerId && body.officerId !== existing.officerId) {
        throw new HttpError(403, "Officers cannot change the data owner.", "not_your_data");
      }
    } else {
      if (body.lineId !== undefined) lineId = String(body.lineId || "");
      if (body.officerId !== undefined) {
        officerId = String(body.officerId || "");
        if (officerId) {
          const officer = await repo.getUserById(officerId);
          if (!officer || officer.role !== "officer") {
            throw new HttpError(400, "Selected officer does not exist.", "invalid_officer");
          }
          ownerName = officer.name;
        } else {
          ownerName = user.name;
        }
      }
    }
    const line = lineId ? await repo.getLine(lineId) : null;
    if (!line) throw new HttpError(400, "Selected line does not exist.", "invalid_line");
    const entry = await repo.updateEntry(id, {
      lineId, lineName: line.name, officerId, ownerName,
      date: meta.date, shift: meta.shift, fields,
    });
    return sendJson(res, 200, { ok: true, entry });
  });

  const lines = wrap(async (req, res) => {
    await ensureReady();
    if (req.method === "GET") {
      return sendJson(res, 200, { ok: true, lines: await repo.listLines() });
    }
    requireMethod(req, ["POST"]);
    await requireAdmin(req);
    const body = readBody(req);
    const data = validateLineInput(body);
    let line = await repo.createLine({ id: newId(), ...data });
    if (body.officerId) {
      const officer = await repo.getUserById(String(body.officerId));
      if (!officer || officer.role !== "officer") {
        throw new HttpError(400, "Selected officer does not exist.", "invalid_officer");
      }
      await assignOfficerToLine(officer.id, line.id);
      line = await repo.getLine(line.id);
    }
    return sendJson(res, 201, { ok: true, line });
  });

  const lineById = wrap(async (req, res) => {
    await ensureReady();
    const id = String((req.query && req.query.id) || "");
    const existing = await repo.getLine(id);
    if (!existing) throw new HttpError(404, "Line not found.", "not_found");
    if (req.method === "GET") return sendJson(res, 200, { ok: true, line: existing });
    requireMethod(req, ["PUT", "PATCH", "DELETE"]);
    await requireAdmin(req);
    if (req.method === "DELETE") {
      await repo.deleteLine(id); // FKs null users.line_id / entries.line_id
      return sendJson(res, 200, { ok: true });
    }
    const body = readBody(req);
    let line = await repo.updateLine(id, validateLineInput(body));
    if (body.officerId !== undefined) {
      const officerId = String(body.officerId || "");
      if (officerId) {
        const officer = await repo.getUserById(officerId);
        if (!officer || officer.role !== "officer") {
          throw new HttpError(400, "Selected officer does not exist.", "invalid_officer");
        }
        await assignOfficerToLine(officerId, id);
      } else if (existing.officerId) {
        await repo.updateUser(existing.officerId, { lineId: "" });
      }
      line = await repo.getLine(id);
    }
    return sendJson(res, 200, { ok: true, line });
  });

  const officers = wrap(async (req, res) => {
    await ensureReady();
    await requireAdmin(req);
    if (req.method === "GET") {
      const list = await repo.listOfficers();
      return sendJson(res, 200, {
        ok: true,
        officers: list.map((o) => serializeUser(o, { includePhone: true })),
      });
    }
    requireMethod(req, ["POST"]);
    const body = readBody(req);
    const profile = cleanProfile(body);
    if (!profile.name) throw new HttpError(400, "Officer name is required.", "invalid_officer");
    const loginId = validateLoginId(body.loginId || body.code);
    if (!isValidPin(body.pin)) {
      throw new HttpError(400, "Officer's first PIN must be 4–6 digits.", "invalid_pin");
    }
    let officer = await repo.createUser({
      id: newId(), loginId, name: profile.name, role: "officer",
      pinHash: await hashPin(body.pin),
      designation: profile.designation, phone: profile.phone, lineId: "",
    });
    if (body.lineId) officer = await assignOfficerToLine(officer.id, String(body.lineId));
    return sendJson(res, 201, { ok: true, officer: serializeUser(officer, { includePhone: true }) });
  });

  const officerById = wrap(async (req, res) => {
    await ensureReady();
    await requireAdmin(req);
    const id = String((req.query && req.query.id) || "");
    const existing = await repo.getUserById(id);
    if (!existing || existing.role !== "officer") {
      throw new HttpError(404, "Officer not found.", "not_found");
    }
    requireMethod(req, ["PUT", "PATCH", "DELETE"]);
    if (req.method === "DELETE") {
      await repo.deleteUser(id); // sessions cascade; entries keep owner snapshot
      return sendJson(res, 200, { ok: true });
    }
    const body = readBody(req);
    const profile = cleanProfile(body);
    if (!profile.name) throw new HttpError(400, "Officer name is required.", "invalid_officer");
    const patch = { ...profile, loginId: validateLoginId(body.loginId || body.code || existing.loginId) };
    const pinReset = Boolean(body.pin);
    if (pinReset) {
      if (!isValidPin(body.pin)) throw new HttpError(400, "New PIN must be 4–6 digits.", "invalid_pin");
      patch.pinHash = await hashPin(body.pin);
    }
    let officer = await repo.updateUser(id, patch);
    if (body.lineId !== undefined) {
      officer = await assignOfficerToLine(id, String(body.lineId || ""));
    }
    if (pinReset) await repo.deleteUserSessions(id);
    return sendJson(res, 200, { ok: true, officer: serializeUser(officer, { includePhone: true }) });
  });

  const adminOverview = wrap(async (req, res) => {
    requireMethod(req, ["GET"]);
    await ensureReady();
    await requireAdmin(req);
    sendJson(res, 200, { ok: true, stats: await repo.stats() });
  });

  return {
    health, bootstrap, setupStatus, setupAdmin, login, logout, me,
    changePin, updateProfile, entries, entryById, lines, lineById,
    officers, officerById, adminOverview,
  };
}
