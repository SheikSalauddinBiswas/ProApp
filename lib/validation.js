import { HttpError } from "./http.js";

// Mirrors ENTRY_FIELDS in index.html so server validation matches the forms.
export const MODULES = ["summary", "line", "hourly", "smv", "quality"];

export const ENTRY_FIELD_SPECS = {
  summary: [
    { key: "style", type: "text", required: true },
    { key: "buyer", type: "text" },
    { key: "target", type: "number", required: true },
    { key: "output", type: "number", required: true },
  ],
  line: [
    { key: "style", type: "text", required: true },
    { key: "manpower", type: "number", required: true },
    { key: "targetHr", type: "number", required: true },
    { key: "output", type: "number", required: true },
  ],
  hourly: [
    { key: "hour", type: "select", required: true, options: ["8 AM", "9 AM", "10 AM", "11 AM", "12 PM", "2 PM", "3 PM", "4 PM", "5 PM", "OT"] },
    { key: "target", type: "number", required: true },
    { key: "achievement", type: "number", required: true },
    { key: "remarks", type: "text" },
  ],
  smv: [
    { key: "style", type: "text", required: true },
    { key: "smv", type: "number", required: true },
    { key: "lossCategory", type: "select", required: true, options: ["Machine Breakdown", "Input Shortage", "Absenteeism", "Quality / Rework", "Power Failure", "Meeting / Training", "Style Changeover", "Waiting for Approval", "Other"] },
    { key: "lossMinutes", type: "number", required: true },
    { key: "reason", type: "text" },
  ],
  quality: [
    { key: "checked", type: "number", required: true },
    { key: "defects", type: "number", required: true },
    { key: "rework", type: "number" },
    { key: "topDefect", type: "select", options: ["Skip Stitch", "Broken Stitch", "Oil Stain", "Measurement", "Open Seam", "Shade", "Others"] },
  ],
};

export const SHIFTS = ["General Shift", "Morning Shift", "Night Shift", "Overtime"];

function cleanText(value, max = 200) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

export function validateEntryFields(module, fields) {
  const specs = ENTRY_FIELD_SPECS[module];
  if (!specs) throw new HttpError(400, "Unknown module.", "invalid_module");
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    throw new HttpError(400, "Entry fields are required.", "invalid_fields");
  }
  const cleaned = {};
  for (const spec of specs) {
    const raw = fields[spec.key];
    if (spec.type === "number") {
      if (raw === "" || raw == null) {
        if (spec.required) throw new HttpError(400, `${spec.key} is required.`, "invalid_fields");
        cleaned[spec.key] = "";
        continue;
      }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        throw new HttpError(400, `${spec.key} must be a number of 0 or more.`, "invalid_fields");
      }
      cleaned[spec.key] = n;
    } else if (spec.type === "select") {
      const v = cleanText(raw, 80);
      if (!v && spec.required) throw new HttpError(400, `${spec.key} is required.`, "invalid_fields");
      if (v && !spec.options.includes(v)) throw new HttpError(400, `${spec.key} has an invalid value.`, "invalid_fields");
      cleaned[spec.key] = v;
    } else {
      const v = cleanText(raw, 300);
      if (!v && spec.required) throw new HttpError(400, `${spec.key} is required.`, "invalid_fields");
      cleaned[spec.key] = v;
    }
  }
  return cleaned;
}

export function validateEntryMeta(body) {
  const date = cleanText(body.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    throw new HttpError(400, "A valid date (YYYY-MM-DD) is required.", "invalid_date");
  }
  const shift = cleanText(body.shift || "General Shift", 40);
  if (!SHIFTS.includes(shift)) throw new HttpError(400, "Invalid shift.", "invalid_shift");
  return { date, shift };
}

export function validateLineInput(body) {
  const name = cleanText(body.name, 80);
  if (!name) throw new HttpError(400, "Line name is required.", "invalid_line");
  const manpower = body.manpower === "" || body.manpower == null ? 0 : Number(body.manpower);
  const targetHr = body.targetHr === "" || body.targetHr == null ? 0 : Number(body.targetHr);
  const smv = body.smv === "" || body.smv == null ? null : Number(body.smv);
  for (const [label, value] of [["manpower", manpower], ["targetHr", targetHr], ["smv", smv]]) {
    if (value != null && (!Number.isFinite(value) || value < 0)) {
      throw new HttpError(400, `${label} must be a number of 0 or more.`, "invalid_line");
    }
  }
  return {
    name,
    floor: cleanText(body.floor || "Sewing Floor 1", 80),
    style: cleanText(body.style, 120),
    manpower: Math.round(manpower),
    targetHr,
    smv,
  };
}

export function validateLoginId(value) {
  const loginId = cleanText(value, 40);
  if (!/^[A-Za-z0-9._-]{2,40}$/.test(loginId)) {
    throw new HttpError(400, "Login ID must be 2–40 letters, numbers, dot, dash or underscore.", "invalid_login_id");
  }
  return loginId;
}

export function cleanProfile(body) {
  return {
    name: cleanText(body.name, 100),
    designation: cleanText(body.designation, 100),
    phone: cleanText(body.phone, 30),
  };
}
