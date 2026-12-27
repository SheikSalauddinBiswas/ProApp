# ProApp — Garment Production Software

Sewing-department production software for a garment factory: a rainbow void-circle
homepage with realistic garments emerging from behind it, a 6-option circle menu
(Summary Production, Line-wise Production, Hourly Target, SMV / Loss Time,
Quality & DHU, Login), summary panels and full details pages per module, officer
profiles with data entry, and an admin panel for lines, officers and PINs.

- **Frontend:** `index.html` (single file, light/dark, English/বাংলা labels)
- **Backend:** One Vercel serverless catch-all function (`api/[...path].js`, Hobby-plan 12-function limit) + shared code in `lib/`
- **Database:** Neon Postgres, connected through Vercel (Storage tab)

## Roles & permissions (enforced on the server, on every request)

| Who | Can see | Can change |
| --- | --- | --- |
| Public (no login) | All reports, lines, entries (view only) | Nothing |
| Officer | Everything, incl. other officers' data | Data entry for their assigned line only; edit/delete **only their own** entries; own profile; own PIN (current PIN verified) |
| Admin | Everything | Everything: all entries, lines (create/edit/delete), officers (create/edit/delete, assign line, set/reset first PIN) |

Rules built into the schema/handlers:

- One officer per line, one line per officer (partial unique index + assignment logic).
- Deleting a line or officer keeps old entries in reports (name snapshots are kept;
  the entry then becomes admin-editable only).
- PINs are stored only as salted scrypt hashes (Node `crypto.scrypt`, no native
  build on Vercel). Sessions are random tokens; only their SHA-256 hash is stored,
  in an `HttpOnly; Secure; SameSite=Lax` cookie (7 days).
- 5 wrong PIN attempts lock the account for 15 minutes.
- Resetting an officer's PIN (admin) or changing your own PIN invalidates other sessions.

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Name | Required | Where it comes from |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Injected automatically when Neon is connected in the Vercel **Storage** tab. Never put it in this repo or in chat. |
| `ADMIN_SETUP_CODE` | Optional, recommended | A code you invent and set yourself in Vercel before first deploy. If set, first-admin setup requires it. After setup completes you may remove it. |

No other secrets are needed. There are **no demo/default accounts** in the code.

## Deploy

1. In Vercel, import this GitHub repo as a project (framework preset: Other;
   no build command, output is the repo root — `index.html` + `api/` functions).
2. Project → **Storage** → create/connect **Neon Postgres** to this project
   (Production + Preview). Confirm `DATABASE_URL` exists under
   Settings → Environment Variables (check the name only, don't copy the value).
3. Optional but recommended: add `ADMIN_SETUP_CODE` (Production) with a code
   only you know.
4. Deploy / redeploy. Tables are created automatically and idempotently on the
   first API request (`lib/schema.js`; same SQL in `db/schema.sql` if you prefer
   to run it manually in the Neon SQL editor first).
5. Verify: open `https://<your-domain>/api/health` → `{"ok":true,...}`.

## First-admin setup (one time, then permanently locked)

1. Open the site, tap the circle, tap **Login**.
2. Because no admin exists yet, you get **First Admin Setup**: name, login ID
   (default `admin`), PIN (4–6 digits), confirm PIN, and the setup code if
   `ADMIN_SETUP_CODE` was set.
3. Submit — you are logged in as admin. Setup is now locked forever: the API
   returns `409` and a database unique index allows only one admin row to exist.
4. In the Admin Panel: create lines, create officers with their first PIN and
   line assignment. Officers log in with that PIN and change it from their profile.

> If you lose the admin PIN there is no in-app recovery (by design — no backdoor).
> Recovery means editing the `users` table directly in Neon, so keep the PIN safe.

## Database tables

| Table | Purpose |
| --- | --- |
| `lines` | Sewing lines: name (unique, case-insensitive), floor, running style, manpower, target/hr, SMV |
| `users` | Admin + officers unified: login ID (unique), role, PIN hash, designation, phone, assigned `line_id`, login lockout fields |
| `sessions` | Hashed session tokens with expiry |
| `entries` | Production entries for all 5 modules: module, line/officer (FK, `ON DELETE SET NULL`), name snapshots, date, shift, exact form values in `fields` JSONB, plus extracted reporting columns (style, buyer, target/output, hour, achievement, SMV, loss category/minutes, checked/defects/rework, top defect) |

## API routes

All responses are JSON: `{ ok: true, ... }` or `{ ok: false, error, code }`.

| Route | Methods | Access |
| --- | --- | --- |
| `/api/health` | GET | Public (DB connectivity check) |
| `/api/bootstrap` | GET | Public (setup state, current user, lines, officers, entries; phone numbers admin-only) |
| `/api/setup/status` | GET | Public |
| `/api/setup/admin` | POST | Public only until first admin exists, then `409` |
| `/api/auth/login` | POST | Public (PIN verified server-side, lockout after 5 failures) |
| `/api/auth/logout` | POST | Session |
| `/api/auth/me` | GET | Session or `user: null` |
| `/api/auth/change-pin` | POST | Session, current PIN verified |
| `/api/auth/profile` | PATCH | Session (own name/designation/phone) |
| `/api/entries` | GET | Public (filters: `module`, `date`, `shift`, `lineId`, `limit`) |
| `/api/entries` | POST | Officer (own line, own name — forced server-side) or Admin (any line/owner) |
| `/api/entries/:id` | GET | Public |
| `/api/entries/:id` | PUT, DELETE | Owner officer or Admin only |
| `/api/lines` | GET | Public |
| `/api/lines` | POST | Admin (optional `officerId` assignment) |
| `/api/lines/:id` | GET | Public |
| `/api/lines/:id` | PUT, DELETE | Admin |
| `/api/officers` | GET, POST | Admin (POST sets the officer's first PIN) |
| `/api/officers/:id` | PUT, DELETE | Admin (PUT can reassign line and reset PIN) |
| `/api/admin/overview` | GET | Admin (line/officer/entry counts, total summary output) |

## Local checks (no database needed)

```bash
npm test        # handler/auth/permission tests with an in-memory fake repo
npm run check   # syntax-check backend modules
```

The frontend is a static file; to try the full stack locally use `vercel dev`
with a Neon database connected (it injects `DATABASE_URL` for you).
