import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

// PINs/passwords are stored only as salted scrypt hashes.
// Node's built-in crypto.scrypt is used instead of bcrypt so there is no
// native module to build on Vercel; parameters are stored in the hash
// string so they can be raised later without invalidating old PINs.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 };

export function newId() {
  return randomUUID();
}

export async function hashPin(pin) {
  const salt = randomBytes(SCRYPT.saltBytes);
  const derived = await scryptAsync(String(pin), salt, SCRYPT.keylen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
  });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p,
    salt.toString("base64"), Buffer.from(derived).toString("base64")].join("$");
}

export async function verifyPin(pin, stored) {
  if (!stored || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const salt = Buffer.from(saltB64, "base64");
  const expected = Buffer.from(hashB64, "base64");
  if (!salt.length || !expected.length) return false;
  let derived;
  try {
    derived = Buffer.from(await scryptAsync(String(pin), salt, expected.length, {
      N: Number(n), r: Number(r), p: Number(p),
    }));
  } catch {
    return false;
  }
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export function isValidPin(pin) {
  return /^\d{4,6}$/.test(String(pin || ""));
}

export function createSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

export function timingSafeStringEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (ba.length !== bb.length) {
    // Still compare against itself to avoid an obvious length shortcut.
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

// The core permission rule, enforced again on the server for every write:
// admin edits/deletes everything; an officer edits/deletes only entries
// they own; everyone else (including other officers) is view-only.
export function canEditEntry(user, entry) {
  if (!user || !entry) return false;
  if (user.role === "admin") return true;
  return user.role === "officer" && entry.officerId === user.id;
}

export function serializeUser(user, { includePhone = false } = {}) {
  if (!user) return null;
  const out = {
    id: user.id,
    loginId: user.loginId,
    code: user.loginId, // frontend profile/admin lists use `code`
    name: user.name,
    role: user.role,
    designation: user.designation || "",
    lineId: user.lineId || "",
    active: user.active !== false,
  };
  if (includePhone) out.phone = user.phone || "";
  return out;
}
