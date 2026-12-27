import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveRoute } from "../lib/router.js";

test("every API route resolves through the single catch-all function", () => {
  const cases = {
    "/api/health": ["health", ""],
    "/api/bootstrap": ["bootstrap", ""],
    "/api/setup/status": ["setupStatus", ""],
    "/api/setup/admin": ["setupAdmin", ""],
    "/api/auth/login": ["login", ""],
    "/api/auth/logout": ["logout", ""],
    "/api/auth/me": ["me", ""],
    "/api/auth/change-pin": ["changePin", ""],
    "/api/auth/profile": ["updateProfile", ""],
    "/api/entries": ["entries", ""],
    "/api/entries/abc-123": ["entryById", "abc-123"],
    "/api/lines": ["lines", ""],
    "/api/lines/line-1": ["lineById", "line-1"],
    "/api/officers": ["officers", ""],
    "/api/officers/off-9": ["officerById", "off-9"],
    "/api/admin/overview": ["adminOverview", ""],
  };
  for (const [path, [name, id]] of Object.entries(cases)) {
    assert.deepEqual(resolveRoute(path), { name, id }, path);
  }
  assert.equal(resolveRoute("/api"), null);
  assert.equal(resolveRoute("/api/nope"), null);
  assert.equal(resolveRoute("/api/entries/a/b"), null);
  assert.equal(resolveRoute("/other/health"), null);
});
