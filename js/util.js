// Small shared helpers: safe HTML templating, formatting, water-year math.

// ---------- HTML templating (escapes every interpolation unless wrapped in raw()) ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(s);
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const part = (v) => v == null || v === false ? "" : v instanceof Raw ? v.s
  : Array.isArray(v) ? v.map(part).join("") : esc(v);
export function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return raw(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- number formatting ----------
export const fmt = (v, d = 0) => v == null || Number.isNaN(v) ? "—" : Number(v).toFixed(d);
export const fmtIn = (v, d = 1) => v == null ? "—" : `${fmt(v, d)}″`;
export const signed = (v, d = 0) => v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(d)}`;
export const pct = (v, m) => (v == null || !m) ? null : Math.round((v / m) * 100);
export const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

// ---------- dates ----------
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const parseDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const fmtDate = (s) => { const d = parseDate(s); return `${MON[d.getMonth()]} ${d.getDate()}`; };
export const dow = (s) => DOW[parseDate(s).getDay()];
export const todayISO = () => { const d = new Date(); return iso(d); };
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function ago(isoStr) {
  const mins = Math.round((Date.now() - new Date(isoStr).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} hr ago`;
  return `${Math.round(h / 24)} days ago`;
}

// ---------- water year (Oct 1 – Sep 30), indexed 0..364, Feb 29 folded into Feb 28 ----------
export const WY_DAYS = 365;
const WY_MD = (() => {           // index -> "MM-DD"
  const out = [], d = new Date(2025, 9, 1);
  for (let i = 0; i < WY_DAYS; i++) { out.push(iso(d).slice(5)); d.setDate(d.getDate() + 1); }
  return out;
})();
const MD_IDX = Object.fromEntries(WY_MD.map((md, i) => [md, i]));
MD_IDX["02-29"] = MD_IDX["02-28"];
export const wyIndex = (isoDate) => MD_IDX[isoDate.slice(5)];
export const waterYear = (isoDate) => { const [y, m] = isoDate.split("-").map(Number); return m >= 10 ? y + 1 : y; };
export const wyMD = (i) => WY_MD[i];
export const wyLabel = (i) => { const [m, d] = WY_MD[i].split("-").map(Number); return `${MON[m - 1]} ${d}`; };
export const WY_MONTH_STARTS = WY_MD.map((md, i) => md.endsWith("-01") ? i : -1).filter((i) => i >= 0);
export const wyMonthName = (i) => MON[Number(WY_MD[i].slice(0, 2)) - 1];

// ---------- stats ----------
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
}

// ---------- small persisted prefs ----------
export const store = {
  get(k, def) { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota */ } },
};

// ---------- View Transitions wrapper (falls back gracefully) ----------
export function transition(fn) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return fn();
  const t = document.startViewTransition(fn);
  t.ready.catch(() => {}); t.finished.catch(() => {});   // aborted transitions (e.g. on resize) are harmless
  return t;
}

// Season labels: NRCS "water year 2027" = the winter of 2026–27.
export const seasonLabel = (wy) => `${wy - 1}–${String(wy).slice(2)}`;
export const seasonShort = (wy) => `’${String(wy - 1).slice(2)}–${String(wy).slice(2)}`;
