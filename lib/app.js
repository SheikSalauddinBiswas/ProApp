import { getDb } from "./db.js";
import { createHandlers } from "./handlers.js";
import { sendJson } from "./http.js";
import { createRepo } from "./repo.js";
import { ensureSchema } from "./schema.js";

let handlers = null;

// Lazily built so importing an API route never needs DATABASE_URL at
// module-load time; the first request creates tables idempotently.
export function getHandlers() {
  if (!handlers) {
    const db = getDb();
    handlers = createHandlers({
      repo: createRepo(db),
      env: process.env,
      ensureReady: () => ensureSchema(db),
    });
  }
  return handlers;
}

export function route(name) {
  return async (req, res) => {
    try {
      await getHandlers()[name](req, res);
    } catch (err) {
      console.error("ProApp API init error:", err && err.message ? err.message : err);
      sendJson(res, 500, {
        ok: false,
        error: err && err.code === "missing_database_url"
          ? "Database is not connected yet. Connect Neon in Vercel (Storage tab) and redeploy."
          : "Server error. Please try again.",
        code: (err && err.code) || "server_error",
      });
    }
  };
}
