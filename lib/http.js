export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || "error";
  }
}

export function sendJson(res, status, body) {
  res.statusCode = status;
  if (typeof res.setHeader === "function") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
  }
  const payload = JSON.stringify(body);
  if (typeof res.end === "function") return res.end(payload);
  if (typeof res.json === "function") return res.json(body);
  return undefined;
}

export function readBody(req) {
  if (req.body == null) return {};
  if (typeof req.body === "string") {
    if (!req.body.trim()) return {};
    try {
      return JSON.parse(req.body);
    } catch {
      throw new HttpError(400, "Invalid JSON body", "invalid_json");
    }
  }
  if (typeof req.body === "object") return req.body;
  return {};
}

export function parseCookies(req) {
  const header = (req.headers && (req.headers.cookie || req.headers.Cookie)) || "";
  const out = {};
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) {
      try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
    }
  }
  return out;
}

export const SESSION_COOKIE = "proapp_session";
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export function sessionCookie(token, env = process.env) {
  const secure = env.NODE_ENV === "development" ? "" : "; Secure";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function clearSessionCookie(env = process.env) {
  const secure = env.NODE_ENV === "development" ? "" : "; Secure";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=0`;
}

export function setCookie(res, value) {
  if (typeof res.setHeader === "function") res.setHeader("Set-Cookie", value);
}

export function requireMethod(req, methods) {
  if (!methods.includes(req.method)) {
    throw new HttpError(405, `Method ${req.method} not allowed`, "method_not_allowed");
  }
}

export function wrap(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { ok: false, error: err.message, code: err.code });
      }
      // Unique-violation and other DB errors: never leak internals/secrets.
      if (err && err.code === "23505") {
        return sendJson(res, 409, { ok: false, error: "That value is already in use.", code: "conflict" });
      }
      if (err && err.code === "23503") {
        return sendJson(res, 400, { ok: false, error: "Referenced record does not exist.", code: "bad_reference" });
      }
      console.error("ProApp API error:", err && err.message ? err.message : err);
      return sendJson(res, 500, { ok: false, error: "Server error. Please try again.", code: "server_error" });
    }
  };
}
