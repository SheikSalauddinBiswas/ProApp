// Single-function routing: Vercel's Hobby plan allows at most 12
// Serverless Functions per deployment, so every /api/* route is served
// by one catch-all function (api/[...path].js) that dispatches here.
const STATIC_ROUTES = {
  "health": "health",
  "bootstrap": "bootstrap",
  "setup/status": "setupStatus",
  "setup/admin": "setupAdmin",
  "auth/login": "login",
  "auth/logout": "logout",
  "auth/me": "me",
  "auth/change-pin": "changePin",
  "auth/profile": "updateProfile",
  "entries": "entries",
  "lines": "lines",
  "officers": "officers",
  "admin/overview": "adminOverview",
};

const ID_ROUTES = {
  "entries": "entryById",
  "lines": "lineById",
  "officers": "officerById",
};

// pathname like "/api/entries/abc123" -> { name: "entryById", id: "abc123" }
export function resolveRoute(pathname) {
  const segments = String(pathname || "")
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    });
  if (segments[0] !== "api" || segments.length < 2) return null;
  const rest = segments.slice(1);
  const joined = rest.join("/");
  if (Object.prototype.hasOwnProperty.call(STATIC_ROUTES, joined)) {
    return { name: STATIC_ROUTES[joined], id: "" };
  }
  if (rest.length === 2 && Object.prototype.hasOwnProperty.call(ID_ROUTES, rest[0])) {
    return { name: ID_ROUTES[rest[0]], id: rest[1] };
  }
  return null;
}
