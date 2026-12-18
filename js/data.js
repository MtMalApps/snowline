// Data loading: pre-built overview files + live per-station history and forecast.
import { store, todayISO, waterYear, wyIndex, WY_DAYS, iso, quantile } from "./util.js";

const AWDB = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1";
const NWS = "https://api.weather.gov";
const ACIS = "https://data.rcc-acis.org";
const TOWN_HISTORY_FROM = "1980-10-01";   // valley observer records loaded from here on
const TOWN_MAX_MISSING = 20;              // winters missing more Oct–Apr snowfall reports are left out
const HIST_CACHE_MAX = 8;       // stations kept in localStorage
const NORMAL_SPAN = [1991, 2020];

const FETCH_TRIES = 3;          // NRCS's load balancer intermittently answers 403; NWS sometimes 5xx
const RETRY_STATUS = new Set([403, 429, 500, 502, 503, 504]);

async function getJSON(url, opts = {}) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { ...opts, headers: { Accept: "application/geo+json, application/json" } });
    if (r.ok) return r.json();
    if (i >= FETCH_TRIES || !RETRY_STATUS.has(r.status)) throw new Error(`${r.status} ${r.statusText} — ${url}`);
    await new Promise((res) => setTimeout(res, 400 * i));
  }
}

// ---------- overview ----------
export async function loadOverview() {
  const [cfg, cur, pl] = await Promise.all([
    getJSON("data/stations.json"),
    getJSON(`data/current.json?t=${Math.floor(Date.now() / 300000)}`),  // bust caches every 5 min
    getJSON("data/places.json").catch(() => ({ places: [] })),
  ]);
  const zones = Object.fromEntries(cur.avyZones.map((z) => [z.id, z]));
  const stations = cfg.stations.map((s) => {
    const sn = cur.snotel[s.id] || {};
    const fc = cur.forecast[`${s.wfo}/${s.gx},${s.gy}`] || null;
    const zone = zones[cur.avyByStation[s.id]] || null;
    const alerts = cur.alerts.filter((a) => a.zones.includes(s.zone));
    return { ...s, sn, fc, zone, alerts, pct: sn.sweMed ? Math.round((sn.swe / sn.sweMed) * 100) : null };
  });
  const places = pl.places.map((p) => {
    const ob = cur.valley?.[p.id] || null;
    return { ...p, ob, model: cur.modeled?.[p.id] || null,
      fc: cur.forecast[`${p.wfo}/${p.gx},${p.gy}`] || null,
      zone: zones[cur.avyByStation[p.id]] || null,
      alerts: cur.alerts.filter((a) => a.zones.includes(p.zone)),
      seasonPct: ob?.season != null && ob.seasonNormal >= 1 ? Math.round((ob.season / ob.seasonNormal) * 100) : null };
  });
  return { areas: cfg.areas, stations, places, alerts: cur.alerts, zones: cur.avyZones, discussions: cur.discussions || [], enso: cur.enso || {}, generated: cur.generated };
}

// ---------- favorites ----------
export const favorites = {
  all: () => new Set(store.get("favs", [])),
  has: (id) => favorites.all().has(id),
  toggle(id) {
    const f = favorites.all();
    f.has(id) ? f.delete(id) : f.add(id);
    store.set("favs", [...f]);
    return f.has(id);
  },
};

// ---------- station history ----------
// Returns { years: {wy: {swe:[365], depth:[365]}}, median:[365] (NRCS official SWE median),
//           depthMedian:[365], band:{p10,p90,min,max} for swe and depth, currentWY, lastIdx }
export async function loadHistory(station) {
  const key = `hist:${station.id}`;
  const today = todayISO();
  const cached = store.get(key, null);
  let raw;
  if (cached && cached.day === today) {
    raw = cached.raw;
  } else {
    const wy = waterYear(today);
    const lastWYStart = `${wy - 2}-10-01`, lastWYEnd = `${wy - 1}-09-30`;
    const [hist, med] = await Promise.all([
      getJSON(`${AWDB}/data?stationTriplets=${station.id}&elements=WTEQ,SNWD&duration=DAILY&beginDate=${station.begin || "1970-01-01"}&endDate=${today}`),
      getJSON(`${AWDB}/data?stationTriplets=${station.id}&elements=WTEQ&duration=DAILY&beginDate=${lastWYStart}&endDate=${lastWYEnd}&centralTendencyType=MEDIAN`),
    ]);
    raw = compact(hist, med);
    saveHist(key, { day: today, raw });
  }
  return analyze(raw, today);
}

function compact(hist, med) {
  const out = { WTEQ: {}, SNWD: {}, median: new Array(WY_DAYS).fill(null) };
  for (const el of hist[0]?.data || []) {
    const code = el.stationElement.elementCode;
    for (const v of el.values) {
      if (v.value == null) continue;
      const wy = waterYear(v.date), i = wyIndex(v.date);
      (out[code][wy] ||= new Array(WY_DAYS).fill(null))[i] = v.value;
    }
  }
  for (const v of med[0]?.data?.[0]?.values || []) {
    if (v.median != null) out.median[wyIndex(v.date)] = v.median;
  }
  return out;
}

function saveHist(key, val) {
  const idx = store.get("hist:index", []).filter((k) => k !== key);
  idx.unshift(key);
  while (idx.length > HIST_CACHE_MAX) localStorage.removeItem(idx.pop());
  store.set("hist:index", idx);
  try { localStorage.setItem(key, JSON.stringify(val)); }
  catch { idx.slice(1).forEach((k) => localStorage.removeItem(k)); store.set("hist:index", [key]); store.set(key, val); }
}

function analyze(raw, today) {
  const currentWY = waterYear(today);
  const lastIdx = wyIndex(today);
  const res = { currentWY, lastIdx, median: raw.median, years: {}, band: {} };
  const wys = new Set([...Object.keys(raw.WTEQ), ...Object.keys(raw.SNWD)].map(Number));
  for (const wy of [...wys].sort()) {
    res.years[wy] = { swe: raw.WTEQ[wy] || null, depth: raw.SNWD[wy] || null };
  }
  // A past year counts only if it has most of its winter (Dec–Apr) recorded.
  const complete = (arr) => arr && arr.slice(61, 212).filter((v) => v != null).length > 120;
  for (const el of ["swe", "depth"]) {
    const past = Object.entries(res.years)
      .filter(([wy, y]) => Number(wy) < currentWY && complete(y[el]));
    const normals = past.filter(([wy]) => wy >= NORMAL_SPAN[0] && wy <= NORMAL_SPAN[1]);
    const medSource = normals.length >= 20 ? normals : past;
    const p10 = [], p90 = [], min = [], max = [], med = [];
    for (let i = 0; i < WY_DAYS; i++) {
      const vals = past.map(([, y]) => y[el][i]).filter((v) => v != null).sort((a, b) => a - b);
      const mvals = medSource.map(([, y]) => y[el][i]).filter((v) => v != null).sort((a, b) => a - b);
      p10.push(quantile(vals, 0.1)); p90.push(quantile(vals, 0.9));
      min.push(vals[0] ?? null); max.push(vals.at(-1) ?? null); med.push(quantile(mvals, 0.5));
    }
    res.band[el] = { p10, p90, min, max, median: med, years: past.map(([wy]) => Number(wy)) };
  }
  // Prefer NRCS's official 1991–2020 SWE median; fill gaps with ours.
  if (raw.median.some((v) => v != null)) {
    res.band.swe.median = res.band.swe.median.map((v, i) => raw.median[i] ?? v);
    res.band.swe.official = true;
  }
  return res;
}

// ---------- valley observer history (NOAA ACIS): season snowfall since Oct 1 and snow depth ----------
// Same shape as loadHistory, with "swe" holding cumulative season snowfall.
export async function loadTownHistory(p) {
  const key = `hist:${p.id}`;
  const today = todayISO();
  const cached = store.get(key, null);
  let raw;
  if (cached && cached.day === today) {
    raw = cached.raw;
  } else {
    const j = await getJSON(`${ACIS}/StnData?uid=${p.obs.uid}&sdate=${TOWN_HISTORY_FROM}&edate=${today}&elems=snow,snwd`);
    raw = townCompact(j.data || [], today);
    saveHist(key, { day: today, raw });
  }
  return analyze(raw, today);
}

const acisNum = (v) => {
  if (v == null || v === "M" || v === "S" || v === "") return null;
  if (v === "T") return 0;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

function townCompact(rows, today) {
  const out = { WTEQ: {}, SNWD: {}, median: new Array(WY_DAYS).fill(null) };
  const cum = {}, miss = {};
  const lastReport = {};                     // last day each winter with a real snowfall report
  for (const [d, sn, sd] of rows) {
    const wy = waterYear(d), i = wyIndex(d);
    const s = acisNum(sn), dep = acisNum(sd);
    if (s == null && i < 212) miss[wy] = (miss[wy] || 0) + 1;
    if (s != null) lastReport[wy] = i;
    cum[wy] = (cum[wy] || 0) + (s || 0);
    (out.WTEQ[wy] ||= new Array(WY_DAYS).fill(null))[i] = Math.round(cum[wy] * 10) / 10;
    if (dep != null) (out.SNWD[wy] ||= new Array(WY_DAYS).fill(null))[i] = dep;
  }
  const cur = waterYear(today);
  // this winter: don't carry the running total past the observer's latest report
  if (out.WTEQ[cur] && lastReport[cur] != null) out.WTEQ[cur].fill(null, lastReport[cur] + 1);
  for (const wy of Object.keys(miss)) if (miss[wy] > TOWN_MAX_MISSING && Number(wy) !== cur) delete out.WTEQ[wy];
  return out;
}

// ---------- live NWS grid (6-hourly snowfall etc.) ----------
export async function loadGrid(s) {
  const j = await getJSON(`${NWS}/gridpoints/${s.wfo}/${s.gx},${s.gy}`);
  const p = j.properties;
  const now = Date.now();
  const series = (layer, conv) => (layer?.values || []).flatMap((v) => {
    if (v.value == null) return [];
    const [start, dur] = v.validTime.split("/");
    const t0 = new Date(start).getTime();
    const m = dur.match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/);
    const hrs = (Number(m[1] || 0) * 24 + Number(m[2] || 0)) || 1;
    return [{ t0, t1: t0 + hrs * 3600e3, v: conv(v.value) }];
  }).filter((x) => x.t1 > now);
  return {
    snow: series(p.snowfallAmount, (mm) => mm / 25.4),
    temp: series(p.temperature, (c) => c * 9 / 5 + 32),
    level: series(p.snowLevel, (m) => m * 3.28084),
    updated: p.updateTime,
    elevFt: Math.round((p.elevation?.value || 0) * 3.28084),
  };
}

export const nrcsReportUrl = (s) => {
  const [id, st] = s.id.split(":");
  return `https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${id}&state=${st.toLowerCase()}`;
};
export const nwsPointUrl = (s) => `https://forecast.weather.gov/MapClick.php?lat=${s.lat}&lon=${s.lon}`;
export const nwsWinterUrl = (wfo) => `https://www.weather.gov/winter?sid=${wfo.toLowerCase()}`;
export const nwsDiscussionUrl = (wfo) => `https://forecast.weather.gov/product.php?site=${wfo}&issuedby=${wfo}&product=AFD`;
export { iso };
