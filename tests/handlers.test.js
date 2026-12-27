import assert from "node:assert/strict";
import { test } from "node:test";

import { canEditEntry, hashPin, verifyPin } from "../lib/auth.js";
import { createHandlers } from "../lib/handlers.js";
import { SCHEMA_STATEMENTS } from "../lib/schema.js";
import { validateEntryFields } from "../lib/validation.js";
import { createFakeRepo } from "./fake-repo.js";

async function call(handler, { method = "GET", body, cookie, query } = {}) {
  const req = { method, body, query: query || {}, headers: cookie ? { cookie } : {} };
  const res = {
    statusCode: null, headers: {}, payload: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(payload) { this.payload = payload; },
  };
  await handler(req, res);
  return {
    status: res.statusCode,
    json: res.payload ? JSON.parse(res.payload) : null,
    setCookie: res.headers["set-cookie"] || "",
  };
}
const cookieOf = (r) => r.setCookie.split(";")[0];

test("pin hashing: salted scrypt, verifies only the right PIN", async () => {
  const hash = await hashPin("1357");
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPin("1357", hash), true);
  assert.equal(await verifyPin("9999", hash), false);
  assert.notEqual(await hashPin("1357"), hash); // random salt
});

test("canEditEntry + entry field validation", () => {
  const admin = { id: "a", role: "admin" };
  const off1 = { id: "o1", role: "officer" };
  const entry = { officerId: "o1" };
  assert.equal(canEditEntry(admin, entry), true);
  assert.equal(canEditEntry(off1, entry), true);
  assert.equal(canEditEntry({ id: "o2", role: "officer" }, entry), false);
  assert.equal(canEditEntry(null, entry), false);
  assert.deepEqual(
    validateEntryFields("quality", { checked: "100", defects: 5, rework: "", topDefect: "Skip Stitch", junk: 1 }),
    { checked: 100, defects: 5, rework: "", topDefect: "Skip Stitch" },
  );
  assert.throws(() => validateEntryFields("summary", { style: "S", target: -1, output: 1 }), /0 or more/);
  assert.throws(() => validateEntryFields("nope", {}), /Unknown module/);
});

test("schema is idempotent DDL with the locking unique indexes", () => {
  const sql = SCHEMA_STATEMENTS.join("\n");
  for (const needle of [
    "CREATE TABLE IF NOT EXISTS lines", "CREATE TABLE IF NOT EXISTS users",
    "CREATE TABLE IF NOT EXISTS sessions", "CREATE TABLE IF NOT EXISTS entries",
    "users_one_admin_idx", "users_one_officer_per_line_idx", "pin_hash", "token_hash",
  ]) assert.ok(sql.includes(needle), needle);
  assert.ok(!/INSERT INTO/i.test(sql), "no seed/demo accounts in schema");
});

test("full flow: setup lock, roles, ownership, admin powers, PIN lifecycle", async () => {
  const repo = createFakeRepo();
  const h = createHandlers({ repo, env: { ADMIN_SETUP_CODE: "test-setup-code" } });

  // Public bootstrap before setup: view-only, setup needed.
  let r = await call(h.bootstrap);
  assert.equal(r.status, 200);
  assert.equal(r.json.setupNeeded, true);
  assert.equal(r.json.user, null);

  // Setup requires the env setup code, then locks permanently.
  r = await call(h.setupAdmin, { method: "POST", body: { name: "Boss", loginId: "admin", pin: "8642", setupCode: "wrong" } });
  assert.equal(r.status, 403);
  r = await call(h.setupAdmin, { method: "POST", body: { name: "Boss", loginId: "admin", pin: "8642", setupCode: "test-setup-code" } });
  assert.equal(r.status, 201);
  assert.match(r.setCookie, /HttpOnly/);
  const adminCookie = cookieOf(r);
  r = await call(h.setupAdmin, { method: "POST", body: { name: "Second", loginId: "admin2", pin: "8642", setupCode: "test-setup-code" } });
  assert.equal(r.status, 409, "second admin setup is locked");

  // Admin creates lines and officers (first PINs set by admin).
  const line1 = (await call(h.lines, { method: "POST", cookie: adminCookie, body: { name: "Line 01", floor: "Sewing Floor 1", style: "ST-1", manpower: 40, targetHr: 180, smv: 12.5 } })).json.line;
  const line2 = (await call(h.lines, { method: "POST", cookie: adminCookie, body: { name: "Line 02", floor: "Sewing Floor 1" } })).json.line;
  assert.ok(line1.id && line2.id);
  r = await call(h.officers, { method: "POST", cookie: adminCookie, body: { name: "Officer One", loginId: "OFF-01", pin: "1357", lineId: line1.id, phone: "01000000000" } });
  assert.equal(r.status, 201);
  assert.equal(r.json.officer.pinHash, undefined, "PIN hash never leaves the server");
  const officer1 = r.json.officer;
  const officer2 = (await call(h.officers, { method: "POST", cookie: adminCookie, body: { name: "Officer Two", loginId: "OFF-02", pin: "2468", lineId: line2.id } })).json.officer;

  // Public can read reports but cannot write; officers cannot use admin APIs.
  assert.equal((await call(h.entries)).status, 200);
  assert.equal((await call(h.entries, { method: "POST", body: {} })).status, 401);

  const login1 = await call(h.login, { method: "POST", body: { loginId: "off-01", pin: "1357" } });
  assert.equal(login1.status, 200, "login ID is case-insensitive");
  const off1Cookie = cookieOf(login1);
  const off2Cookie = cookieOf(await call(h.login, { method: "POST", body: { loginId: "OFF-02", pin: "2468" } }));
  assert.equal((await call(h.officers, { cookie: off1Cookie })).status, 403);
  assert.equal((await call(h.adminOverview, { cookie: off1Cookie })).status, 403);
  assert.equal((await call(h.lines, { method: "POST", cookie: off1Cookie, body: { name: "Line 99" } })).status, 403);

  // Officer 1 enters data; a forged other-line/owner in the body is ignored.
  r = await call(h.entries, {
    method: "POST", cookie: off1Cookie,
    body: { module: "summary", lineId: line2.id, officerId: officer2.id, date: "2026-12-27", shift: "General Shift", fields: { style: "ST-1", buyer: "Buyer A", target: 1440, output: 1180 } },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.entry.lineId, line1.id, "officer entry forced to own line");
  assert.equal(r.json.entry.officerId, officer1.id, "officer entry forced to self as owner");
  const entryId = r.json.entry.id;

  // Invalid module fields are rejected server-side.
  r = await call(h.entries, { method: "POST", cookie: off1Cookie, body: { module: "quality", date: "2026-12-27", shift: "General Shift", fields: { checked: -5, defects: 1 } } });
  assert.equal(r.status, 400);

  // Officer 2 can view but not edit/delete Officer 1's data.
  const seen = await call(h.entries, { cookie: off2Cookie, query: { module: "summary" } });
  assert.equal(seen.json.entries.length, 1);
  const editBody = { date: "2026-12-27", shift: "General Shift", fields: { style: "ST-1", buyer: "Buyer A", target: 1440, output: 1200 } };
  assert.equal((await call(h.entryById, { method: "PUT", cookie: off2Cookie, query: { id: entryId }, body: editBody })).status, 403);
  assert.equal((await call(h.entryById, { method: "DELETE", cookie: off2Cookie, query: { id: entryId } })).status, 403);
  // Officer 1 edits own data; cannot move it to another line.
  assert.equal((await call(h.entryById, { method: "PUT", cookie: off1Cookie, query: { id: entryId }, body: { ...editBody, lineId: line2.id } })).status, 403);
  r = await call(h.entryById, { method: "PUT", cookie: off1Cookie, query: { id: entryId }, body: editBody });
  assert.equal(r.status, 200);
  assert.equal(r.json.entry.fields.output, 1200);

  // Admin edits anything and can reassign ownership; rights follow owner.
  r = await call(h.entryById, { method: "PUT", cookie: adminCookie, query: { id: entryId }, body: { ...editBody, lineId: line1.id, officerId: officer2.id } });
  assert.equal(r.status, 200);
  assert.equal((await call(h.entryById, { method: "PUT", cookie: off1Cookie, query: { id: entryId }, body: editBody })).status, 403);
  assert.equal((await call(h.entryById, { method: "PUT", cookie: off2Cookie, query: { id: entryId }, body: editBody })).status, 200);

  // Officer changes own PIN (current PIN verified); old PIN stops working.
  assert.equal((await call(h.changePin, { method: "POST", cookie: off1Cookie, body: { currentPin: "0000", newPin: "9753" } })).status, 401);
  assert.equal((await call(h.changePin, { method: "POST", cookie: off1Cookie, body: { currentPin: "1357", newPin: "9753" } })).status, 200);
  assert.equal((await call(h.login, { method: "POST", body: { loginId: "OFF-01", pin: "1357" } })).status, 401);
  assert.equal((await call(h.login, { method: "POST", body: { loginId: "OFF-01", pin: "9753" } })).status, 200);

  // Admin resets Officer 2's PIN: existing sessions die, new PIN works.
  r = await call(h.officerById, { method: "PUT", cookie: adminCookie, query: { id: officer2.id }, body: { name: "Officer Two", loginId: "OFF-02", lineId: line2.id, pin: "1122" } });
  assert.equal(r.status, 200);
  assert.equal((await call(h.me, { cookie: off2Cookie })).json.user, null, "reset kills old sessions");
  const off2Cookie2 = cookieOf(await call(h.login, { method: "POST", body: { loginId: "OFF-02", pin: "1122" } }));
  assert.ok(off2Cookie2.includes("proapp_session="));

  // Reassigning a line unassigns its previous officer (one officer/line).
  r = await call(h.officerById, { method: "PUT", cookie: adminCookie, query: { id: officer1.id }, body: { name: "Officer One", loginId: "OFF-01", lineId: line2.id } });
  assert.equal(r.status, 200);
  const boot = await call(h.bootstrap, { cookie: adminCookie });
  assert.equal(boot.json.lines.find((l) => l.id === line2.id).officerId, officer1.id);
  assert.equal(boot.json.officers.find((o) => o.id === officer2.id).lineId, "");

  // Deleting an officer keeps their entries (snapshot), admin-only edit.
  assert.equal((await call(h.officerById, { method: "DELETE", cookie: adminCookie, query: { id: officer2.id } })).status, 200);
  const afterDelete = await call(h.entryById, { query: { id: entryId } });
  assert.equal(afterDelete.json.entry.officerId, "");
  assert.equal(afterDelete.json.entry.officerName, "Officer Two");
  assert.equal((await call(h.entryById, { method: "PUT", cookie: off1Cookie, query: { id: entryId }, body: editBody })).status, 403);
  assert.equal((await call(h.entryById, { method: "DELETE", cookie: adminCookie, query: { id: entryId } })).status, 200);

  // Admin overview + logout.
  const overview = await call(h.adminOverview, { cookie: adminCookie });
  assert.equal(overview.json.stats.lines, 2);
  await call(h.logout, { method: "POST", cookie: adminCookie, body: {} });
  assert.equal((await call(h.me, { cookie: adminCookie })).json.user, null);
});

test("login lockout after repeated wrong PINs", async () => {
  const repo = createFakeRepo();
  const h = createHandlers({ repo, env: {} });
  await call(h.setupAdmin, { method: "POST", body: { name: "Boss", loginId: "admin", pin: "8642" } });
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(h.login, { method: "POST", body: { loginId: "admin", pin: "0000" } })).status, 401);
  }
  assert.equal((await call(h.login, { method: "POST", body: { loginId: "admin", pin: "8642" } })).status, 429);
});
