import { getDb } from "./db.js";
import { createHandlers } from "./handlers.js";
import { sendJson } from "./http.js";
import { createRepo } from "./repo.js";
import { ensureSchema } from "./schema.js";
import { resolveRoute } from "./router.js";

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


// Entry point for the single catch-all serverless function.
export async function dispatch(req, res) {
  let url;
  try {
    url = new URL(req.url || "/", "http://localhost");
  } catch {
    return sendJson(res, 400, { ok: false, error: "Bad request.", code: "bad_request" });
  }
  const resolved = resolveRoute(url.pathname);
  if (!resolved) {
    return sendJson(res, 404, { ok: false, error: "Not found.", code: "not_found" });
  }
  const query = {};
  for (const [key, value] of url.searchParams.entries()) query[key] = value;
  if (resolved.id) query.id = resolved.id;
  req.query = query;
  return route(resolved.name)(req, res);
}
