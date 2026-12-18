// Snowline — app shell, router, overview + station views.
import { html, raw, esc, $, $$, fmt, fmtIn, signed, ordinal, fmtDate, dow, ago, store, transition, iso,
  wyLabel, wyIndex, WY_DAYS, seasonLabel, seasonShort } from "./util.js";
import { loadOverview, loadHistory, loadTownHistory, loadGrid, favorites, nrcsReportUrl, nwsPointUrl, nwsWinterUrl, nwsDiscussionUrl } from "./data.js";
import { seasonChart, yearBars, forecastBars, ensoLabel } from "./charts.js";

// ---------------------------------------------------------------- constants
const COMPARE_COLORS = ["var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];
const MAX_COMPARE = COMPARE_COLORS.length;
const DANGER_NAMES = { 1: "Low", 2: "Moderate", 3: "Considerable", 4: "High", 5: "Extreme" };
const DANGER_COLORS = { 1: "#50b848", 2: "#fff200", 3: "#f7941e", 4: "#ed1c24", 5: "#1a1a1a" };
const LEAFLET = {
  css: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  js: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
};

const state = {
  data: null,
  q: "",
  selArea: null,                          // area expanded in the briefing / highlighted on the map
  overviewScroll: null,
  tableSort: { key: "s72", dir: -1 },
  mapMetric: store.get("mapMetric", "depth"),
  layers: { town: true, peak: true, snotel: true, ...store.get("mapLayers", {}) },
  compare: {},                            // stationId -> [wy,...]
  metric: "swe",
  yearsHl: store.get("yearsHl", "compare"),   // year bars highlight: "compare" | "enso"
};

// ---------------------------------------------------------------- helpers
const areaName = (id) => state.data.areas.find((a) => a.id === id)?.name ?? id;
const fmtElev = (ft) => `${Number(ft).toLocaleString()} ft`;
// ---------------------------------------------------------------- theme
const THEMES = ["auto", "light", "dark"];
function applyTheme(t) {
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  store.set("theme", t === "auto" ? null : t);
  const btn = $("#theme");
  btn.querySelector("use").setAttribute("href", t === "dark" ? "#i-moon" : t === "light" ? "#i-sun" : "#i-auto");
  btn.setAttribute("aria-label", `Theme: ${t}. Click to change.`);
  btn.title = `Theme: ${t}`;
  if (state.map) { setMapTiles(); drawMapLayers(); }
}

// ---------------------------------------------------------------- boot
async function boot() {
  applyTheme(store.get("theme", null) ?? "auto");
  $("#theme").addEventListener("click", () => {
    const cur = store.get("theme", null) ?? "auto";
    applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
  });
  $("#refresh").addEventListener("click", () => refresh(true));
  $("#sheet").addEventListener("click", (e) => { if (e.target.closest("[data-close]") || e.target === e.currentTarget) $("#sheet").close(); });
  addEventListener("hashchange", () => transition(route));
  await refresh(false);
  setInterval(() => { if (state.data) $("#updated").textContent = `Updated ${ago(state.data.generated)}`; }, 60000);
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
}

async function refresh(userAsked) {
  const btn = $("#refresh");
  btn.classList.add("spin");
  try {
    state.data = await loadOverview();
    $("#updated").textContent = `Updated ${ago(state.data.generated)}`;
    $("#updated").title = new Date(state.data.generated).toLocaleString();
    if (userAsked) localStorage.removeItem("hist:index");
    route();
  } catch (e) {
    console.error(e);
    $("#view").innerHTML = html`<div class="error">Couldn’t load snow data. ${e.message}</div>`.s;
  } finally {
    btn.classList.remove("spin");
  }
}

function route() {
  const m = location.hash.match(/^#\/s\/(.+)$/), mp = location.hash.match(/^#\/p\/(.+)$/);
  if ($("#view").dataset.page === "overview" && (m || mp)) state.overviewScroll = { brief: $("#brief")?.scrollTop ?? 0, page: scrollY };
  if (m) renderStation(decodeURIComponent(m[1]));
  else if (mp) renderPlace(decodeURIComponent(mp[1]));
  else renderOverview();
}

// ================================================================ OVERVIEW (briefing + map)
const MAP_TILES = {
  light: { base: "https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}",
           ref: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}" },
  dark:  { base: "https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade_Dark/MapServer/tile/{z}/{y}/{x}",
           ref: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}" },
};
const SEQ = ["#dbe9fb", "#b6d5f8", "#84b9f3", "#519ced", "#2370cd", "#1757ac", "#0e3d7e"];
const DIV = {
  light: ["#dc3c3d", "#f0a39a", "#d5d9de", "#9dc8f7", "#1b64be"],
  dark:  ["#eb6263", "#9a4a49", "#5a6068", "#2a5f9e", "#6aabf1"],
};
const isDark = () => document.documentElement.dataset.theme === "dark" ||
  (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
const binIdx = (v, edges) => edges.findIndex((t) => v < t);
const pctIdx = (p) => p < 70 ? 0 : p < 90 ? 1 : p <= 110 ? 2 : p <= 130 ? 3 : 4;
const pctColor = (p) => p == null ? "var(--line)" : `var(--div-${pctIdx(p)})`;

const KIND = { town: "Town", pass: "Mountain pass", ski: "Ski area" };
const NOHRSC = "https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer";
const NOHRSC_DEPTH_LAYER = 3;
const WEB_MERC = 20037508.342789244;
const placeDepth = (p) => p.ob?.depth != null ? p.ob.depth : p.model?.depth ?? null;

const MAP_METRICS = {
  depth: { label: "Snow on ground", short: "On ground", neutral: true,
    station: (s) => s.sn.depth, place: placeDepth, area: () => null,
    color: () => "#ffffff",
    fmtv: (v) => v == null ? "—" : `${fmt(v, 0)}″` },
  s72: { label: "Snow 72 h", short: "72 h",
    station: (s) => s.fc?.s72, place: (p) => p.fc?.s72, area: (a) => a.s72max,
    color: (v) => v == null ? "#9aa3ad" : SEQ[binIdx(v, [0.5, 2, 4, 8, 12, 18, Infinity])],
    fmtv: (v) => v == null ? "—" : `${fmt(v, 0)}″`,
    legend: () => [["< ½″", SEQ[0]], ["½–2″", SEQ[1]], ["2–4″", SEQ[2]], ["4–8″", SEQ[3]], ["8–12″", SEQ[4]], ["12–18″", SEQ[5]], ["18″ +", SEQ[6]]] },
  s7: { label: "Snow 7 days", short: "7 d",
    station: (s) => s.fc?.s7, place: (p) => p.fc?.s7, area: (a) => a.s7max,
    color: (v) => v == null ? "#9aa3ad" : SEQ[binIdx(v, [1, 3, 6, 12, 18, 30, Infinity])],
    fmtv: (v) => v == null ? "—" : `${fmt(v, 0)}″`,
    legend: () => [["< 1″", SEQ[0]], ["1–3″", SEQ[1]], ["3–6″", SEQ[2]], ["6–12″", SEQ[3]], ["12–18″", SEQ[4]], ["18–30″", SEQ[5]], ["30″ +", SEQ[6]]] },
  pct: { label: "Season vs normal", short: "Season",
    station: (s) => s.pct, place: (p) => p.seasonPct, area: (a) => a.pct,
    color: (v) => v == null ? "#9aa3ad" : DIV[isDark() ? "dark" : "light"][pctIdx(v)],
    fmtv: (v) => v == null ? "—" : `${v}%`,
    legend: () => { const d = DIV[isDark() ? "dark" : "light"]; return [["< 70%", d[0]], ["70–89%", d[1]], ["90–110%", d[2]], ["111–130%", d[3]], ["> 130%", d[4]]]; } },
  avy: { label: "Avalanche", short: "Avy",
    station: (s) => s.zone?.level > 0 ? s.zone.level : null, place: (p) => p.zone?.level > 0 ? p.zone.level : null, area: (a) => a.avy || null,
    color: (v) => v > 0 ? DANGER_COLORS[v] : "#9aa3ad",
    fmtv: (v) => v > 0 ? DANGER_NAMES[v] : "—",
    legend: () => Object.entries(DANGER_NAMES).map(([k, n]) => [`${k} ${n}`, DANGER_COLORS[k]]) },
};
const VALLEY_MAX_FT = 6500;   // towns above this (e.g. Cooke City) are left out of "valley" summaries
const townElev = (p) => p.elev || p.fc?.elevFt || 0;
const isValley = (p) => p.kind === "town" && townElev(p) < VALLEY_MAX_FT;
const LAYERS = [["town", "Towns"], ["peak", "Passes & ski areas"], ["snotel", "SNOTEL"]];
const layerOf = (x) => !x.kind ? "snotel" : x.kind === "town" ? "town" : "peak";
const medianOf = (arr) => { const a = arr.filter((v) => v != null).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const range = (arr) => { const a = arr.filter((v) => v != null); return a.length ? [Math.min(...a), Math.max(...a)] : null; };
const byS72 = (x, y) => (y.fc?.s72 ?? -1) - (x.fc?.s72 ?? -1);

function areaStats() {
  return state.data.areas.map((a) => {
    const st = state.data.stations.filter((s) => s.area === a.id);
    const pl = state.data.places.filter((p) => p.area === a.id);
    const towns = pl.filter((p) => p.kind === "town"), peaks = pl.filter((p) => p.kind !== "town");
    const mtn = [...st, ...peaks];
    const m72 = range(mtn.map((x) => x.fc?.s72));
    return { ...a, stations: st, towns, peaks, all: [...st, ...pl],
      pct: medianOf(st.map((s) => s.pct)),
      s72min: m72?.[0] ?? null, s72max: m72?.[1] ?? null,
      s7max: range(mtn.map((x) => x.fc?.s7))?.[1] ?? null,
      v72max: range(towns.map((p) => p.fc?.s72))?.[1] ?? null,
      vdep: range(towns.map((p) => p.ob?.depth)),
      avy: [...st, ...pl].reduce((m, x) => Math.max(m, x.zone?.level ?? 0), 0),
      top: [...mtn].sort(byS72)[0] };
  });
}

function headline(areas) {
  const region = medianOf(state.data.stations.map((s) => s.pct));
  const ranked = [...areas].filter((a) => a.s72max != null).sort((a, b) => b.s72max - a.s72max);
  const first = ranked[0];
  let lead;
  if (!first || first.s72max < 2) {
    lead = "A quiet stretch in the mountains: little new snow is forecast in the next 72 hours.";
  } else {
    const others = ranked.slice(1, 3).filter((a) => a.s72max >= first.s72max * 0.55);
    lead = `Heaviest mountain snow in the next 72 hours: ${first.name}, up to ${fmt(first.s72max, 0)}″ at ${first.top.name}` +
      (others.length ? `, followed by ${others.map((a) => `${a.name} (${fmt(a.s72max, 0)}″)`).join(" and ")}.` : ".");
  }
  const word = region == null ? "" : region < 70 ? "well below" : region < 90 ? "below" : region <= 110 ? "near" : "above";
  return lead + (region == null ? "" : ` Snowpack is ${word} normal: the typical SNOTEL site is at ${region}% of median.`);
}

function valleyLine() {
  const towns = state.data.places.filter(isValley);
  const rep = towns.filter((p) => p.ob?.depth != null);
  const on = rep.filter((p) => p.ob.depth >= 1);
  const tp = medianOf(towns.map((p) => p.seasonPct));
  const parts = [rep.length ? (on.length ? `there’s snow on the ground in ${on.length} of ${rep.length} reporting towns` : `none of ${rep.length} reporting towns has snow on the ground`) : null,
    tp != null ? `snowfall since Oct 1 is running about ${tp}% of normal` : null].filter(Boolean);
  let s = parts.length ? `In the valleys, ${parts.join(", and ")}.` : "";
  const fc = towns.filter((p) => p.fc?.s72 >= 1).sort(byS72);
  if (fc.length) {
    const more = fc.slice(1, 3);
    s += ` Most valley snow in the next 72 hours: ${fc[0].name} ${fmt(fc[0].fc.s72, 0)}″${more.length ? `, ${more.map((p) => `${p.name} ${fmt(p.fc.s72, 0)}″`).join(", ")}` : ""}.`;
  } else {
    s += " Little or no valley snow is forecast in the next 72 hours.";
  }
  return s.trim();
}

// Lowest forecast snow level in the next 3 days, on days a town expects some snow.
function lowestSnowLevel() {
  let best = null;
  for (const p of state.data.places) {
    if (!isValley(p)) continue;
    (p.fc?.days || []).slice(0, 3).forEach((d) => {
      if (d.lvl != null && (d.snow ?? 0) >= 0.1 && (!best || d.lvl < best.lvl ||
          (d.lvl === best.lvl && d.date < best.date))) best = { lvl: d.lvl, date: d.date, p, floor: d.lvl <= townElev(p) };
    });
  }
  return best;
}

function renderOverview() {
  document.title = "Snowline · Montana & Idaho snow";
  const d = state.data;
  const view = $("#view");
  setPage("overview");
  const areas = areaStats();
  state.areas = areas;
  const rated = d.zones.filter((z) => z.level > 0);
  const maxLvl = rated.reduce((m, z) => Math.max(m, z.level), 0);
  const atMax = rated.filter((z) => z.level === maxLvl);
  const events = Object.entries(d.alerts.reduce((m, a) => ((m[a.event] = (m[a.event] || 0) + 1), m), {}))
    .sort((a, b) => b[1] - a[1]);
  const now = new Date(d.generated);
  const dateline = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const nTowns = d.places.filter((p) => p.kind === "town").length;
  const lvl = lowestSnowLevel();

  view.innerHTML = html`
  <div class="split">
    <div class="mapcol">
      <div id="map" role="application" aria-label="Map of snow on the ground, towns, passes, ski areas and SNOTEL stations"></div>
      <div class="map-ctl">
        <div class="seg" role="group" aria-label="Map shows">
          ${Object.entries(MAP_METRICS).map(([k, m]) => html`<button type="button" data-metric="${k}" aria-pressed="${state.mapMetric === k}">${m.label}</button>`)}
        </div>
        <div class="map-lyr" role="group" aria-label="Show on map">
          ${LAYERS.map(([k, l]) => html`<button type="button" data-layer="${k}" aria-pressed="${state.layers[k]}">${raw(markIcon(k))}${l}</button>`)}
        </div>
      </div>
      <div class="map-legend" id="legend"></div>
    </div>

    <div class="brief" id="brief">
      <div class="dateline">${dateline} · data from ${now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · ${nTowns} towns, ${d.places.length - nTowns} passes &amp; ski areas, ${d.stations.length} SNOTEL sites</div>
      <h1 class="headline">${headline(areas)}</h1>
      <p class="subhead">${valleyLine()}</p>

      <dl class="facts">
        <div><dt>Snow level</dt><dd>${lvl ? html`${lvl.floor ? html`<b>Snow to the valley floor</b> by ${lvl.date === iso(new Date()) ? "today" : dow(lvl.date)}, starting near ${lvl.p.name}`
          : html`Down to <b>${lvl.lvl.toLocaleString()} ft</b> ${lvl.date === iso(new Date()) ? "today" : dow(lvl.date)} near ${lvl.p.name}`} <span class="muted">· lowest forecast for any valley town in the next 3 days</span>` : html`<span class="muted">No valley snow forecast in the next 3 days</span>`}</dd></div>
        <div><dt>Avalanche</dt><dd>${maxLvl ? html`<span class="dsq" style="--dc:${DANGER_COLORS[maxLvl]}"></span>${DANGER_NAMES[maxLvl]} in ${atMax.length} of ${rated.length} rated zones <span class="muted">(${[...new Set(atMax.map((z) => z.centerId))].join(", ")})</span>` : "No ratings issued"}</dd></div>
        <div><dt>Alerts</dt><dd>${d.alerts.length ? html`<button type="button" class="linkish" id="alerts-btn">${events.map(([e, n]) => `${e}${n > 1 ? ` ×${n}` : ""}`).join(" · ")}</button>` : "None active"}</dd></div>
      </dl>

      ${d.discussions?.length ? html`
      <section class="block" aria-labelledby="h-fx">
        <h2 id="h-fx" class="block-h">From the forecasters</h2>
        ${d.discussions.map((x, i) => html`
          <details class="fx" ${i === 0 ? raw("open") : ""}>
            <summary><span class="fx-office">${x.office}</span><span class="fx-first">${x.bullets[0] || x.summary || ""}</span><span class="fx-time">${x.issued ? ago(x.issued) : ""}</span></summary>
            <ul>${(x.bullets.length ? x.bullets : [x.summary]).map((b) => html`<li>${b}</li>`)}</ul>
            <a href="${nwsDiscussionUrl(x.wfo)}" target="_blank" rel="noopener">Full ${x.office} discussion</a>
          </details>`)}
      </section>` : ""}

      <section class="block" aria-labelledby="h-areas">
        <div class="block-head">
          <h2 id="h-areas" class="block-h">Areas</h2>
          <label class="search"><svg aria-hidden="true"><use href="#i-search"/></svg><span class="sr-only">Find a town, pass, ski area or station</span>
            <input id="q" type="search" placeholder="Find a town, pass, station" value="${state.q}" autocomplete="off"></label>
        </div>
        <div id="areas"></div>
      </section>

      <footer class="brief-foot">
        <p>Towns: snow on the ground and snowfall reported by NWS and co-op weather observers (NOAA ACIS); normals are the 1991–2020 median for the date.
          Mountains: NRCS SNOTEL snowpack, medians are 1991–2020 normals. Map snow cover: NOAA NOHRSC daily modeled snow depth.
          Forecasts: NWS gridded forecast for each place’s 2.5 km cell. Avalanche: avalanche.org and regional centers.
          Not an avalanche forecast; read your local center’s full forecast before entering avalanche terrain.</p>
        <p><button type="button" class="linkish" id="all-table">All SNOTEL stations as a sortable table</button></p>
      </footer>
    </div>
  </div>`.s;

  $("#alerts-btn")?.addEventListener("click", () => openAlerts(d.alerts, "Active winter alerts"));
  $("#all-table").addEventListener("click", () => openAllTable());
  $("#q").addEventListener("input", (e) => { state.q = e.target.value; renderAreas(); });
  $$("[data-metric]", view).forEach((b) => b.addEventListener("click", () => {
    state.mapMetric = b.dataset.metric; store.set("mapMetric", state.mapMetric);
    $$("[data-metric]", view).forEach((x) => x.setAttribute("aria-pressed", x === b));
    renderAreas(); drawMapLayers();
  }));
  $$("[data-layer]", view).forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.layer;
    state.layers = { ...state.layers, [k]: !state.layers[k] }; store.set("mapLayers", state.layers);
    b.setAttribute("aria-pressed", state.layers[k]);
    drawMapLayers();
  }));
  renderAreas();
  initMap();
  if (state.overviewScroll != null) $("#brief").scrollTop = state.overviewScroll.brief, scrollTo(0, state.overviewScroll.page);
}

const placeHref = (x) => x.kind ? `#/p/${encodeURIComponent(x.id)}` : `#/s/${encodeURIComponent(x.id)}`;

function renderAreas() {
  const box = $("#areas");
  const met = MAP_METRICS[state.mapMetric];
  const q = state.q.trim().toLowerCase();
  const favs = favorites.all();
  const dash = html`<span class="muted">–</span>`;
  const inch = (v) => v == null ? dash : `${fmt(v, 0)}″`;
  const avyCell = (z) => z?.level > 0 ? html`<span class="dsq" style="--dc:${DANGER_COLORS[z.level]}" title="${DANGER_NAMES[z.level]}: ${z.name}"></span>${z.level}` : dash;
  const pctCell = (p, what) => p == null ? dash : html`<span class="pct-dot" style="--m:${pctColor(p)}"></span><span title="${what}">${p}%</span>`;
  const name = (x, extra) => html`<td class="l"><button type="button" class="star-sm" data-fav="${x.id}" aria-pressed="${favs.has(x.id)}" aria-label="${favs.has(x.id) ? "Remove from" : "Add to"} favorites"><svg aria-hidden="true"><use href="#i-star"/></svg></button>
      <a href="${placeHref(x)}">${x.name}</a> ${extra}</td>`;
  const elevTag = (ft) => ft ? html`<span class="elev">${ft.toLocaleString()}′</span>` : "";
  const row = (x) => {
    if (x.kind === "town") return html`<tr class="st-row">${name(x, elevTag(x.elev))}
      <td>${x.ob?.depth != null ? inch(x.ob.depth) : x.model ? html`<span class="muted" title="No observer nearby: NOAA modeled depth">~${fmt(x.model.depth, 0)}″</span>` : dash}</td>
      <td class="strong">${inch(x.fc?.s72)}</td><td></td>
      <td>${pctCell(x.seasonPct, "Snowfall since Oct 1 vs. normal")}</td><td>${avyCell(x.zone)}</td></tr>`;
    if (x.kind) return html`<tr class="st-row">${name(x, elevTag(x.elev || x.fc?.elevFt))}
      <td>${x.model ? html`<span class="muted" title="NOAA modeled depth">~${fmt(x.model.depth, 0)}″</span>` : dash}</td>
      <td></td><td class="strong">${inch(x.fc?.s72)}</td><td></td><td>${avyCell(x.zone)}</td></tr>`;
    return html`<tr class="st-row">${name(x, elevTag(x.elev))}
      <td>${inch(x.sn.depth)}</td><td></td><td class="strong">${inch(x.fc?.s72)}</td>
      <td>${pctCell(x.pct, "Snowpack (SWE) vs. median")}</td><td>${avyCell(x.zone)}</td></tr>`;
  };
  const sub = (kind, label, n, note) => html`<tr class="sub-h sub-${kind}"><td colspan="6"><div class="sub-in"><span class="sub-t">${raw(markIcon(kind, 11))}${label}<span class="sub-n">${n}</span></span>${note ? html`<span class="sub-note">${note}</span>` : ""}</div></td></tr>`;
  const head = html`<thead><tr><th class="l" scope="col">Area</th><th scope="col" title="Towns: observed. Passes, ski areas: modeled. SNOTEL: measured.">On ground</th>
    <th scope="col">Town 72 h</th><th scope="col">Mtn 72 h</th><th scope="col" title="SNOTEL: snowpack vs. median. Towns: snowfall since Oct 1 vs. normal.">Season</th><th scope="col">Avy</th></tr></thead>`;
  const everything = [...state.data.places, ...state.data.stations];

  if (q) {
    const hits = everything.filter((x) => x.name.toLowerCase().includes(q) || areaName(x.area).toLowerCase().includes(q));
    box.innerHTML = hits.length
      ? html`<table class="areas">${head}<tbody>${hits.map(row)}</tbody></table>`.s
      : html`<p class="empty">Nothing matches “${state.q}”.</p>`.s;
  } else {
    const favList = everything.filter((x) => favs.has(x.id));
    box.innerHTML = html`<table class="areas">${head}
      ${favList.length ? html`<tbody class="grp open"><tr class="area-row fav"><th class="l" scope="rowgroup" colspan="6">Your places</th></tr>${favList.map(row)}</tbody>` : ""}
      ${state.areas.map((a) => {
        const open = state.selArea === a.id;
        return html`<tbody class="grp ${open ? "open" : ""}" data-area="${a.id}">
          <tr class="area-row" tabindex="0" role="button" aria-expanded="${open}" data-sel="${a.id}">
            <th class="l" scope="rowgroup"><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg>${a.name}${met.neutral ? "" : html`<span class="swatch" style="--c:${met.color(met.area(a))}"></span>`}</th>
            <td>${a.vdep ? (a.vdep[1] - a.vdep[0] >= 1 ? `${fmt(a.vdep[0], 0)}–${fmt(a.vdep[1], 0)}″` : `${fmt(a.vdep[1], 0)}″`) : dash}</td>
            <td class="strong">${inch(a.v72max)}</td>
            <td class="strong">${a.s72max == null ? dash : a.s72max - a.s72min >= 1 ? `${fmt(a.s72min, 0)}–${fmt(a.s72max, 0)}″` : `${fmt(a.s72max, 0)}″`}</td>
            <td>${pctCell(a.pct, "Median SNOTEL snowpack vs. median")}</td>
            <td>${a.avy ? html`<span class="dsq" style="--dc:${DANGER_COLORS[a.avy]}" title="${DANGER_NAMES[a.avy]}"></span>${a.avy}` : dash}</td>
          </tr>
          ${open ? html`
            ${a.towns.length ? html`${sub("town", "Towns", a.towns.length, "Observed snow on the ground · Season = snowfall since Oct 1 vs. normal")}${[...a.towns].sort(byS72).map(row)}` : ""}
            ${a.peaks.length ? html`${sub("peak", "Passes & ski areas", a.peaks.length, "~ = NOAA modeled snow depth")}${[...a.peaks].sort(byS72).map(row)}` : ""}
            ${sub("snotel", "SNOTEL sites", a.stations.length, "Measured snowpack · Season = snow water vs. median")}${[...a.stations].sort(byS72).map(row)}` : ""}
        </tbody>`;
      })}
    </table>
    <p class="note">On ground: the range across the area’s towns. Town 72 h: the most forecast for any town. Mtn 72 h: the range across SNOTEL sites, passes and ski areas.
      Season: the median SNOTEL snowpack vs. normal. Select an area to see every place in it.</p>`.s;
  }
  $$("[data-sel]", box).forEach((r) => {
    const go = () => selectArea(state.selArea === r.dataset.sel ? null : r.dataset.sel, true);
    r.addEventListener("click", go);
    r.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
  $$("[data-fav]", box).forEach((b) => b.addEventListener("click", () => {
    favorites.toggle(b.dataset.fav); renderAreas();
  }));
}

const allPoints = () => [...state.data.stations, ...state.data.places].map((x) => [x.lat, x.lon]);

function selectArea(id, fromList) {
  state.selArea = id;
  renderAreas();
  drawMapLayers();
  if (id && !fromList) {
    const row = $(`[data-sel="${id}"]`);
    row?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  if (state.map) {
    const a = state.areas.find((x) => x.id === id);
    state.map.flyToBounds(a ? a.all.map((x) => [x.lat, x.lon]) : allPoints(), { padding: [40, 40], maxZoom: a ? 9 : 7, duration: 0.6 });
  }
}

// ---------------------------------------------------------------- map
let leafletLoading;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  leafletLoading ||= new Promise((res, rej) => {
    const css = Object.assign(document.createElement("link"), { rel: "stylesheet", href: LEAFLET.css });
    const js = Object.assign(document.createElement("script"), { src: LEAFLET.js, onload: res, onerror: rej });
    document.head.append(css, js);
  });
  return leafletLoading;
}

async function initMap() {
  state.map?.remove(); state.map = null; state.snowLayer = null;
  try { await loadLeaflet(); } catch { $("#map").innerHTML = '<p class="empty">Map couldn’t load. Check your connection.</p>'; return; }
  if (!$("#map")) return;
  const L = window.L;
  const map = L.map("map", { zoomControl: false, attributionControl: true, zoomSnap: 0.25 });
  L.control.zoom({ position: "bottomright" }).addTo(map);
  state.map = map;
  map.createPane("snowcover");
  map.getPane("snowcover").style.zIndex = 250;          // above hillshade, below labels and shading
  map.createPane("labels");
  map.getPane("labels").style.zIndex = 450;            // above area shading, below station dots
  map.getPane("labels").style.pointerEvents = "none";
  state.mapLayers = L.layerGroup().addTo(map);
  map.on("zoomend", drawMapLayers);
  map.on("popupopen", () => $(".mapcol")?.classList.add("pop-open"));
  map.on("popupclose", () => $(".mapcol")?.classList.remove("pop-open"));
  setMapTiles();
  const sel = state.areas.find((a) => a.id === state.selArea);
  map.fitBounds(sel ? sel.all.map((x) => [x.lat, x.lon]) : allPoints(), { padding: [30, 30], maxZoom: sel ? 9 : 7 });
  drawMapLayers();
}

function setMapTiles() {
  const L = window.L, map = state.map;
  if (!map) return;
  state.tiles?.forEach((t) => t.remove());
  const t = MAP_TILES[isDark() ? "dark" : "light"];
  state.tiles = [
    L.tileLayer(t.base, { maxZoom: 13, maxNativeZoom: 13, attribution: "Esri, USGS, NOAA, NRCS, NWS, avalanche.org" }).addTo(map),
    L.tileLayer(t.ref, { maxZoom: 16, pane: "labels", opacity: 0.9 }).addTo(map),
  ];
  state.tiles[0].bringToBack();
}

// NOAA NOHRSC modeled snow depth, drawn as 256 px tiles from the map service's export endpoint.
function snowCoverLayer() {
  const L = window.L;
  const day = iso(new Date());
  const Layer = L.TileLayer.extend({
    getTileUrl({ x, y, z }) {
      const size = (2 * WEB_MERC) / 2 ** z;
      const x0 = -WEB_MERC + x * size, y1 = WEB_MERC - y * size;
      return `${NOHRSC}/export?bbox=${x0},${y1 - size},${x0 + size},${y1}&bboxSR=3857&imageSR=3857&size=256,256` +
        `&format=png32&transparent=true&layers=show:${NOHRSC_DEPTH_LAYER}&f=image&d=${day}`;
    },
  });
  return new Layer("", { pane: "snowcover", opacity: 0.72, maxZoom: 13, maxNativeZoom: 11 });
}

let snowLegend;
async function loadSnowLegend() {
  if (snowLegend) return snowLegend;
  try {
    const j = await (await fetch(`${NOHRSC}/legend?f=json`)).json();
    const items = j.layers.find((l) => l.layerId === NOHRSC_DEPTH_LAYER)?.legend || [];
    const short = (v) => v < 1 ? `${Math.round(v * 10) / 10}` : `${Math.round(v)}`;
    snowLegend = items.slice(0, 9).map((it, i) => {
      const [lo, hi] = it.label.split("-").map(Number);
      const label = i === 0 ? "trace" : i === 8 ? `${short(lo)}″ +` : `${short(lo)}–${short(hi)}″`;
      return { label, img: `data:${it.contentType};base64,${it.imageData}` };
    });
  } catch { snowLegend = []; }
  return snowLegend;
}

// map marker shapes: towns square, passes & ski areas triangle, SNOTEL circle
// Marker identity: shape AND color say what a point is. Towns: dark square. Passes & ski areas:
// orange triangle. SNOTEL: small white circle. In value modes the fill shows the value and the
// thick colored outline keeps the type readable.
const KIND_COLOR = {
  town: () => isDark() ? "#f2f4f7" : "#1d2733",
  peak: () => "#e8641f",
  snotel: () => isDark() ? "#8b939c" : "#ffffff",
};
const MARK_SIZE = { town: [13, 15, 18], peak: [15, 17, 20], snotel: [8, 10, 12] };   // px at zoom <7, <8, 8+
const MARK_SVG = {
  town: (f, k, w = 1.6) => `<rect x="1.3" y="1.3" width="7.4" height="7.4" rx="0.6" fill="${f}" stroke="${k}" stroke-width="${w}"/>`,
  peak: (f, k, w = 1.6) => `<path d="M5 0.9 9.4 8.9H.6Z" fill="${f}" stroke="${k}" stroke-width="${w}" stroke-linejoin="round"/>`,
  snotel: (f, k, w = 1.3) => `<circle cx="5" cy="5" r="3.9" fill="${f}" stroke="${k}" stroke-width="${w}"/>`,
};
const markIcon = (kind, px = 11) => `<svg viewBox="0 0 10 10" width="${px}" height="${px}" aria-hidden="true">${MARK_SVG[kind](KIND_COLOR[kind](), kind === "snotel" ? (isDark() ? "#9aa3ad" : "#1d2733") : KIND_COLOR[kind]())}</svg>`;

const POP_BAR_MAX_IN = 12;   // popup mini-bars: full height = 12" in a day
function popupHtml(x) {
  const days = x.fc?.days || [];
  const isSt = !x.kind;
  const elev = x.elev || (x.kind === "ski" ? x.fc?.elevFt : null);
  const meta = isSt ? `SNOTEL · ${fmtElev(x.elev)} · ${areaName(x.area)}`
    : `${KIND[x.kind]}${elev ? ` · ${fmtElev(elev)}${x.kind === "ski" ? " (forecast cell)" : ""}` : ""} · ${areaName(x.area)}`;
  const now = isSt
    ? html`Depth <b>${x.sn.depth ?? "—"}″</b> · SWE <b>${fmtIn(x.sn.swe)}</b> · ${x.pct != null ? html`<b>${x.pct}%</b> of median` : "no median"}`
    : x.ob?.depth != null
      ? html`On the ground <b>${fmt(x.ob.depth, 0)}″</b> <span class="muted">(${fmtDate(x.ob.date)})</span>${x.ob.season != null ? html` · since Oct 1 <b>${fmt(x.ob.season, 1)}″</b>${x.seasonPct != null ? html` (${x.seasonPct}% of normal)` : ""}` : ""}`
      : x.model ? html`About <b>${fmt(x.model.depth, 0)}″</b> on the ground <span class="muted">(NOAA model)</span>` : "";
  return html`<div class="pop"><h3>${x.name}</h3>
    <div class="r">${meta}</div>
    <div class="pop-now">${now}
      ${x.zone?.level > 0 ? html`<br>Avalanche <span class="dsq" style="--dc:${DANGER_COLORS[x.zone.level]}"></span><b>${DANGER_NAMES[x.zone.level]}</b> · ${x.zone.name}` : ""}</div>
    ${days.length ? html`<table class="pop-fc" aria-label="7-day forecast">
      <thead><tr><th></th>${days.map((d, i) => html`<th scope="col">${i === 0 ? "Today" : dow(d.date)}</th>`)}</tr></thead>
      <tbody>
        <tr class="bars"><th></th>${days.map((d) => html`<td><i style="height:${d.snow ? Math.max(8, Math.min(100, d.snow / POP_BAR_MAX_IN * 100)) : 0}%"></i></td>`)}</tr>
        <tr><th scope="row">Snow″</th>${days.map((d) => html`<td class="sn">${d.snow == null ? "—" : d.snow < 0.1 ? "0" : fmt(d.snow, d.snow < 10 ? 1 : 0)}</td>`)}</tr>
        <tr><th scope="row">Hi/lo °F</th>${days.map((d) => html`<td>${d.hi == null ? "—" : `${d.hi}/${d.lo}`}</td>`)}</tr>
        <tr><th scope="row">Snow lvl</th>${days.map((d) => html`<td>${d.lvl == null ? "—" : d.lvl < 1000 ? "<1k" : `${(d.lvl / 1000).toFixed(1)}k`}</td>`)}</tr>
        <tr><th scope="row">Gust mph</th>${days.map((d) => html`<td>${d.gust ?? "—"}</td>`)}</tr>
      </tbody></table>
      <div class="r small">72 h <b>${fc72(x)}</b> · 7 days <b>${fmtIn(x.fc?.s7, 0)}</b> · NWS grid ${x.fc?.elevFt ? `${x.fc.elevFt.toLocaleString()} ft` : ""}</div>` : html`<div class="r">No forecast available.</div>`}
    <a class="go" href="${placeHref(x)}">${isSt ? "Station details, history and 6-hour forecast" : x.ob ? "Forecast, observations and history" : "Full forecast"} →</a></div>`.s;
}

function drawMapLayers() {
  const L = window.L, map = state.map;
  if (!map) return;
  const met = MAP_METRICS[state.mapMetric];
  const layers = state.mapLayers;
  layers.clearLayers();
  const sel = state.selArea;
  const ink = isDark() ? "#e8ecf0" : "#1d2733";
  const depthMode = state.mapMetric === "depth";

  if (depthMode && !state.snowLayer) state.snowLayer = snowCoverLayer().addTo(map);
  if (!depthMode && state.snowLayer) { state.snowLayer.remove(); state.snowLayer = null; }

  if (state.mapMetric === "avy") {
    for (const z of state.data.zones) {
      const lvl = z.level > 0 ? z.level : 0;
      for (const ring of z.geom || []) {
        const poly = L.polygon(ring.map(([x, y]) => [y, x]), {
          color: lvl ? DANGER_COLORS[lvl] : "#8b939c", weight: 1.5, fillColor: lvl ? DANGER_COLORS[lvl] : "#8b939c",
          fillOpacity: lvl ? 0.42 : 0.12, dashArray: lvl ? null : "4 4" }).addTo(layers);
        poly.bindTooltip(`${z.name}: ${lvl ? DANGER_NAMES[lvl] : "no rating"}`, { sticky: true });
        poly.on("click", () => window.open(z.link, "_blank", "noopener"));
      }
    }
  } else if (!depthMode) {
    for (const a of state.areas) {
      const v = met.area(a);
      const dim = sel && sel !== a.id;
      const poly = L.polygon(hull(a.stations.map((s) => [s.lat, s.lon])), {
        color: met.color(v), weight: sel === a.id ? 2.5 : 1, opacity: dim ? 0.35 : 0.9,
        fillColor: met.color(v), fillOpacity: dim ? 0.1 : sel === a.id ? 0.14 : 0.3 }).addTo(layers);
      poly.bindTooltip(`${a.name} · mountains ${met.short} ${met.fmtv(v)}`, { sticky: true });
      poly.on("click", () => selectArea(sel === a.id ? null : a.id, false));
    }
  } else if (sel) {
    const a = state.areas.find((x) => x.id === sel);
    if (a) L.polygon(hull(a.all.map((x) => [x.lat, x.lon])), { color: ink, weight: 1.5, dashArray: "5 4", fill: false, interactive: false }).addTo(layers);
  }

  const z = map.getZoom();
  const items = [...(state.layers.snotel ? state.data.stations : []),
    ...state.data.places.filter((p) => state.layers[layerOf(p)])];
  for (const x of items) {
    const kind = layerOf(x);
    const v = x.kind ? met.place(x) : met.station(x);
    const inSel = !sel || x.area === sel;
    const kc = KIND_COLOR[kind]();
    let fill, stroke, w;
    if (depthMode) { fill = kc; stroke = kind === "peak" ? "#ffffff" : kind === "town" ? (isDark() ? "#1d2733" : "#ffffff") : ink; w = kind === "snotel" ? 1.3 : 1.2; }
    else { fill = v == null ? (kind === "snotel" ? "none" : "#ffffff") : met.color(v); stroke = kind === "snotel" ? ink : kc; w = kind === "snotel" ? 1.3 : 2.2; }
    const size = Math.round(MARK_SIZE[kind][z < 7 ? 0 : z < 8 ? 1 : 2] * (inSel ? 1 : 0.75));
    const icon = L.divIcon({ className: `mk mk-${kind}${inSel ? "" : " dim"}`, iconSize: [size, size],
      html: `<svg viewBox="0 0 10 10" width="${size}" height="${size}">${MARK_SVG[kind](fill, stroke, w)}</svg>` });
    const mk = L.marker([x.lat, x.lon], { icon, keyboard: false, riseOnHover: true, zIndexOffset: kind === "town" ? 200 : kind === "peak" ? 100 : 0 }).addTo(layers);
    const label = `${x.name} ${met.fmtv(v)}${x.kind && !x.ob && depthMode && v != null ? " (model)" : ""}`;
    if (sel && inSel) mk.bindTooltip(label, { permanent: true, direction: "right", offset: [size / 2, 0], className: "st-label" });
    else mk.bindTooltip(label, { direction: "top", offset: [0, -size / 2] });
    mk.bindPopup(() => popupHtml(x), { maxWidth: 360, minWidth: 280, autoPanPaddingTopLeft: [10, 90], autoPanPaddingBottomRight: [10, 20] });
  }
  drawLegend(met, depthMode);
}

async function drawLegend(met, depthMode) {
  const box = $("#legend");
  if (!box) return;
  if (depthMode) {
    const items = await loadSnowLegend();
    if (!$("#legend") || state.mapMetric !== "depth") return;
    box.innerHTML = html`<span class="lg-t">Snow depth <span class="muted">(NOAA model)</span></span>
      ${items.map((it) => html`<span class="row"><img src="${it.img}" alt="" width="14" height="10">${it.label}</span>`)}`.s;
  } else {
    box.innerHTML = html`<span class="lg-t">${met.label}</span>${met.legend().map(([l, c]) => html`<span class="row"><i style="--c:${c}"></i>${l}</span>`)}`.s;
  }
}

// buffered convex hull around an area's stations (lon/lat), for shading
function hull(points) {
  const pts = [];
  for (const [lat, lon] of points) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      pts.push([lon + Math.cos(a) * 0.17, lat + Math.sin(a) * 0.12]);
    }
  }
  pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)].map(([x, y]) => [y, x]);
}

// ---------------------------------------------------------------- all-stations table (sheet)
function openAllTable() {
  $("#sheet-title").textContent = "All stations";
  $("#sheet").classList.add("wide");
  renderTable($("#sheet-body"), state.data.stations);
  $("#sheet").showModal();
  $("#sheet").addEventListener("close", () => $("#sheet").classList.remove("wide"), { once: true });
}

function renderTable(box, list) {
  const cols = [
    ["name", "Station", (s) => s.name, "l"],
    ["area", "Area", (s) => areaName(s.area), "l"],
    ["elev", "Elev ft", (s) => s.elev],
    ["depth", "Depth″", (s) => s.sn.depth],
    ["d72", "Δ 3 d″", (s) => s.sn.d72],
    ["swe", "SWE″", (s) => s.sn.swe],
    ["pct", "% median", (s) => s.pct],
    ["s24", "24 h″", (s) => s.fc?.s24],
    ["s72", "72 h″", (s) => s.fc?.s72],
    ["s7", "7 d″", (s) => s.fc?.s7],
    ["avy", "Avy", (s) => s.zone?.level ?? -1],
  ];
  const { key, dir } = state.tableSort;
  const getter = cols.find((c) => c[0] === key)[2];
  const sorted = [...list].sort((a, b) => {
    const x = getter(a), y = getter(b);
    if (x == null) return 1; if (y == null) return -1;
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
  });
  const cell = (k, s) => {
    switch (k) {
      case "name": return html`<a href="#/s/${encodeURIComponent(s.id)}" data-close>${s.name}</a>`;
      case "area": return html`<span class="muted">${areaName(s.area)}</span>`;
      case "elev": return s.elev.toLocaleString();
      case "depth": return s.sn.depth ?? "—";
      case "d72": return signed(s.sn.d72);
      case "swe": return fmt(s.sn.swe, 1);
      case "pct": return s.pct == null ? "—" : html`<span class="pct-dot" style="--m:${pctColor(s.pct)}"></span>${s.pct}%`;
      case "s24": case "s72": case "s7": return s.fc?.[k] == null ? "—" : fmt(s.fc[k], 1);
      case "avy": return s.zone?.level > 0 ? html`<span class="dsq" style="--dc:${DANGER_COLORS[s.zone.level]}"></span>${s.zone.level}` : html`<span class="muted">—</span>`;
    }
  };
  box.innerHTML = html`<div class="table-wrap"><table class="data">
    <caption class="sr-only">All stations, sortable</caption>
    <thead><tr>${cols.map(([k, l, , cls]) => html`<th scope="col" class="${cls || ""}" ${k === key ? raw(`aria-sort="${dir > 0 ? "ascending" : "descending"}"`) : ""}><button type="button" data-sort="${k}">${l}</button></th>`)}</tr></thead>
    <tbody>${sorted.map((s) => html`<tr>${cols.map(([k, , , cls]) => html`<td class="${cls || ""}">${cell(k, s)}</td>`)}</tr>`)}</tbody>
  </table></div>`.s;
  $$("[data-sort]", box).forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.sort;
    state.tableSort = { key: k, dir: state.tableSort.key === k ? -state.tableSort.dir : (["name", "area"].includes(k) ? 1 : -1) };
    renderTable(box, list);
    $(`[data-sort="${k}"]`, box)?.focus();
  }));
}

const fc72 = (s) => s.fc?.s72 == null ? "—" : fmtIn(s.fc.s72, 0);

// ---------------------------------------------------------------- alerts sheet
function openAlerts(alerts, title) {
  const fmtT = (t) => t ? new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
  $("#sheet-title").textContent = title;
  $("#sheet-body").innerHTML = html`<div class="alert-list">${alerts.map((a) => html`
    <details class="alert-item">
      <summary class="alert-sum"><h3>${a.event}</h3><span class="when">until ${fmtT(a.ends)}</span></summary>
      <div class="when">${a.sender} · ${a.area}</div>
      <pre>${a.description}${a.instruction ? "\n\n" + a.instruction : ""}</pre>
    </details>`)}</div>`.s;
  $("#sheet").showModal();
}

function setPage(p) {
  $("#view").dataset.page = p;
  document.body.dataset.page = p;
  if (p !== "overview") { state.map?.remove(); state.map = null; }
}

// ================================================================ STATION
async function renderStation(id) {
  const s = state.data.stations.find((x) => x.id === id);
  const view = $("#view");
  setPage("station");
  if (!s) { view.innerHTML = html`<p class="empty">Station not found. <a href="#/">Back to all stations</a></p>`.s; return; }
  document.title = `${s.name} · Snowline`;
  scrollTo(0, 0);
  const fav = favorites.has(s.id);
  const sn = s.sn, fc = s.fc;
  state.compare[s.id] ||= null;   // filled after history loads

  view.innerHTML = html`
    <div class="detail-head">
      <a class="icon-btn back" href="#/" aria-label="Back to all stations"><svg><use href="#i-back"/></svg></a>
      <div class="grow">
        <h1>${s.name}</h1>
        <div class="meta">${fmtElev(s.elev)} · ${areaName(s.area)} · ${s.state} · SNOTEL ${s.id.split(":")[0]}</div>
      </div>
      <button class="icon-btn star" type="button" data-fav="${s.id}" aria-pressed="${fav}" aria-label="${fav ? "Remove from" : "Add to"} favorites"><svg aria-hidden="true"><use href="#i-star"/></svg></button>
    </div>
    <div class="links">
      <a class="btn" href="${nwsPointUrl(s)}" target="_blank" rel="noopener">NWS point forecast <svg aria-hidden="true"><use href="#i-ext"/></svg></a>
      <a class="btn" href="${nwsWinterUrl(s.wfo)}" target="_blank" rel="noopener">NWS winter page (${s.wfo}) <svg aria-hidden="true"><use href="#i-ext"/></svg></a>
      <a class="btn" href="${nwsDiscussionUrl(s.wfo)}" target="_blank" rel="noopener">Forecast discussion <svg aria-hidden="true"><use href="#i-ext"/></svg></a>
      ${s.zone ? html`<a class="btn" href="${s.zone.link}" target="_blank" rel="noopener">Avalanche forecast <svg aria-hidden="true"><use href="#i-ext"/></svg></a>` : ""}
      <a class="btn" href="${nrcsReportUrl(s)}" target="_blank" rel="noopener">NRCS station page <svg aria-hidden="true"><use href="#i-ext"/></svg></a>
    </div>

    ${alertsPanel(s.alerts)}

    <section class="panel" aria-labelledby="h-now">
      <div class="panel-head"><h2 id="h-now">Right now</h2><span class="sub">${sn.date ? `SNOTEL reading for ${fmtDate(sn.date)}` : ""}</span></div>
      <div class="kpis" id="kpis">
        <div class="kpi"><span class="label">Snow depth</span><span class="value">${sn.depth ?? "—"}<small>″</small></span>
          <span class="sub">${signed(sn.d24)}″ 24 h · ${signed(sn.d72)}″ 3 days</span></div>
        <div class="kpi"><span class="label">Snow water equivalent</span><span class="value">${fmt(sn.swe, 1)}<small>″</small></span>
          <span class="sub">${signed(sn.swe7, 1)}″ past 7 days</span></div>
        <div class="kpi"><span class="label">Percent of median</span><span class="value">${s.pct ?? "—"}<small>%</small></span>
          <span class="sub">median for the date ${fmtIn(sn.sweMed)}</span></div>
        <div class="kpi" data-k="rank"><span class="label">Rank for this date</span><span class="value">…</span><span class="sub">loading history</span></div>
        <div class="kpi" data-k="peak"><span class="label">Median peak</span><span class="value">…</span><span class="sub"></span></div>
        <div class="kpi" data-k="pace"><span class="label">Pace vs median</span><span class="value">…</span><span class="sub"></span></div>
      </div>
    </section>

    <div class="panel-grid">
      ${forecastPanel(s, "at this station")}
      ${s.zone ? avyPanel(s.zone) : noAvy}
    </div>

    ${historyPanels("Water (SWE)")}`.s;

  $("[data-fav]", view).addEventListener("click", (e) => {
    const on = favorites.toggle(s.id);
    e.currentTarget.setAttribute("aria-pressed", on);
  });

  wireForecast(s);

  // history
  try {
    const hist = await loadHistory(s);
    if (location.hash !== `#/s/${encodeURIComponent(s.id)}`) return;   // navigated away
    renderHistory(s, hist);
    $$("[data-metric]", view).forEach((b) => b.addEventListener("click", () => {
      state.metric = b.dataset.metric;
      $$("[data-metric]", view).forEach((x) => x.setAttribute("aria-pressed", x === b));
      renderHistory(s, hist);
    }));
  } catch (e) {
    console.error(e);
    $("#season-chart").innerHTML = html`<div class="error">Couldn’t load station history from NRCS. ${e.message}</div>`.s;
    $("#years-chart").innerHTML = "";
  }
}

// ================================================================ PLACE (town, pass, ski area)
const kmBetween = (a, b) => Math.hypot((b.lon - a.lon) * 111.32 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110.57);
const NEAR_SNOTEL = 3;

async function renderPlace(id) {
  const p = state.data.places.find((x) => x.id === id);
  const view = $("#view");
  setPage("station");
  if (!p) { view.innerHTML = html`<p class="empty">Place not found. <a href="#/">Back to the overview</a></p>`.s; return; }
  document.title = `${p.name} · Snowline`;
  scrollTo(0, 0);
  const fav = favorites.has(p.id);
  const ob = p.ob;
  const near = [...state.data.stations].map((s) => [s, kmBetween(p, s)]).sort((a, b) => a[1] - b[1]).slice(0, NEAR_SNOTEL);
  const hasHist = p.kind === "town" && p.obs && ob;
  const elev = p.elev || (p.kind === "ski" ? p.fc?.elevFt : null);
  state.compare[p.id] ||= null;
  const ext = (href, label) => html`<a class="btn" href="${href}" target="_blank" rel="noopener">${label} <svg aria-hidden="true"><use href="#i-ext"/></svg></a>`;

  const kpis = hasHist ? html`
      <div class="kpi"><span class="label">Snow on the ground</span><span class="value">${fmt(ob.depth, 0)}<small>″</small></span>
        <span class="sub">${ob.depthNormal != null ? `normal for the date ${fmt(ob.depthNormal, 0)}″` : "reported " + fmtDate(ob.date)}</span></div>
      <div class="kpi"><span class="label">New snow, last report</span><span class="value">${fmt(ob.snow24, 1)}<small>″</small></span>
        <span class="sub">${fmt(ob.snow7, 1)}″ in the past 7 days</span></div>
      <div class="kpi"><span class="label">Snowfall since Oct 1</span><span class="value">${fmt(ob.season, 1)}<small>″</small></span>
        <span class="sub">${ob.seasonNormal != null ? `normal by now ${fmt(ob.seasonNormal, 1)}″` : "no normal (short record)"}</span></div>
      <div class="kpi"><span class="label">Percent of normal</span><span class="value">${p.seasonPct ?? "—"}<small>${p.seasonPct != null ? "%" : ""}</small></span>
        <span class="sub">season snowfall to date</span></div>
      <div class="kpi" data-k="rank"><span class="label">Rank for this date</span><span class="value">…</span><span class="sub">loading history</span></div>`
    : html`
      ${ob ? html`<div class="kpi"><span class="label">Snow on the ground</span><span class="value">${fmt(ob.depth, 0)}<small>″</small></span>
        <span class="sub">reported ${fmtDate(ob.date)}</span></div>
      <div class="kpi"><span class="label">New snow, last report</span><span class="value">${fmt(ob.snow24, 1)}<small>″</small></span>
        <span class="sub">${fmt(ob.snow7, 1)}″ in the past 7 days</span></div>` : ""}
      ${p.model ? html`<div class="kpi"><span class="label">Modeled snow depth</span><span class="value">${fmt(p.model.depth, 0)}<small>″</small></span>
        <span class="sub">NOAA NOHRSC analysis</span></div>
      <div class="kpi"><span class="label">Modeled snow water</span><span class="value">${fmt(p.model.swe, 1)}<small>″</small></span>
        <span class="sub">NOAA NOHRSC analysis</span></div>` : ""}`;

  view.innerHTML = html`
    <div class="detail-head">
      <a class="icon-btn back" href="#/" aria-label="Back to the overview"><svg><use href="#i-back"/></svg></a>
      <div class="grow">
        <h1>${p.name}</h1>
        <div class="meta">${KIND[p.kind]}${elev ? ` · ${fmtElev(elev)}${p.kind === "ski" ? " (forecast cell)" : ""}` : ""} · ${areaName(p.area)}${p.state ? ` · ${p.state}` : ""}</div>
      </div>
      <button class="icon-btn star" type="button" data-fav="${p.id}" aria-pressed="${fav}" aria-label="${fav ? "Remove from" : "Add to"} favorites"><svg aria-hidden="true"><use href="#i-star"/></svg></button>
    </div>
    <div class="links">
      ${ext(nwsPointUrl(p), "NWS point forecast")}
      ${ext(nwsWinterUrl(p.wfo), `NWS winter page (${p.wfo})`)}
      ${ext(nwsDiscussionUrl(p.wfo), "Forecast discussion")}
      ${p.zone ? ext(p.zone.link, "Avalanche forecast") : ""}
    </div>

    ${alertsPanel(p.alerts)}

    <section class="panel" aria-labelledby="h-now">
      <div class="panel-head"><h2 id="h-now">Right now</h2><span class="sub">${p.obs ? `Observer: ${p.obs.name}, ${p.obs.km} km away${ob ? ` · report for ${fmtDate(ob.date)}` : ""}` : p.kind === "town" ? "No snow observer nearby" : ""}</span></div>
      ${kpis.s.trim() ? html`<div class="kpis" id="kpis">${kpis}</div>` : html`<p class="muted">No current snow data for this spot.</p>`}
      <div class="near"><span class="toolbar-label">Nearest SNOTEL:</span>
        ${near.map(([s, d]) => html`<a href="#/s/${encodeURIComponent(s.id)}">${s.name}</a> <span class="muted">${fmtElev(s.elev)} · ${Math.round(d * 0.621)} mi · ${s.sn.depth ?? "—"}″ deep · ${s.pct != null ? `${s.pct}% of median` : "no median"}</span>`).reduce((a, b, i) => i ? html`${a}<span class="sep"> | </span>${b}` : b, "")}
      </div>
    </section>

    <div class="panel-grid">
      ${forecastPanel(p, p.kind === "town" ? "over town" : "at this spot")}
      ${p.zone ? avyPanel(p.zone) : noAvy}
    </div>

    ${hasHist ? historyPanels("Season snowfall") : ""}`.s;

  $("[data-fav]", view).addEventListener("click", (e) => {
    const on = favorites.toggle(p.id);
    e.currentTarget.setAttribute("aria-pressed", on);
  });
  wireForecast(p);
  if (!hasHist) return;
  try {
    const hist = await loadTownHistory(p);
    if (location.hash !== `#/p/${encodeURIComponent(p.id)}`) return;
    renderHistory(p, hist);
    $$("[data-metric]", view).forEach((b) => b.addEventListener("click", () => {
      state.metric = b.dataset.metric;
      $$("[data-metric]", view).forEach((x) => x.setAttribute("aria-pressed", x === b));
      renderHistory(p, hist);
    }));
  } catch (e) {
    console.error(e);
    $("#season-chart").innerHTML = html`<div class="error">Couldn’t load this observer’s history from NOAA ACIS. ${e.message}</div>`.s;
    $("#years-chart").innerHTML = "";
    setKpi("rank", "—", "history unavailable");
  }
}

function alertsPanel(alerts) {
  return alerts.length ? html`<section class="panel" aria-labelledby="h-alerts">
      <div class="panel-head"><h2 id="h-alerts">Active alerts</h2></div>
      <div class="alert-list">${alerts.map((a) => html`<details class="alert-item"><summary class="alert-sum"><h3>${a.event}</h3>
        <span class="when">until ${new Date(a.ends).toLocaleString(undefined, { weekday: "short", hour: "numeric" })}</span></summary>
        <pre>${a.description}${a.instruction ? "\n\n" + a.instruction : ""}</pre></details>`)}</div>
    </section>` : "";
}

function historyPanels(firstLabel) {
  return html`
    <section class="panel" aria-labelledby="h-season">
      <div class="panel-head"><h2 id="h-season">This season vs. past years</h2>
        <div class="seg" role="group" aria-label="Measure">
          <button type="button" data-metric="swe" aria-pressed="${state.metric === "swe"}">${firstLabel}</button>
          <button type="button" data-metric="depth" aria-pressed="${state.metric === "depth"}">Snow depth</button>
        </div></div>
      <div class="chips" id="compare"></div>
      <div class="legend" id="season-legend"></div>
      <div id="season-chart"><div class="skeleton-chart"></div></div>
      <p class="note" id="season-note"></p>
      <details style="margin-top:8px"><summary class="muted" style="cursor:pointer;font-size:13px">Show as table</summary><div class="scroll-x" id="season-table"></div></details>
    </section>

    <section class="panel" aria-labelledby="h-years">
      <div class="panel-head"><div><h2 id="h-years">This date, every winter</h2><div class="sub" id="years-sub"></div></div>
        <div class="seg" role="group" aria-label="Highlight">
          <span class="seg-label">Highlight</span>
          <button type="button" data-hl="compare" aria-pressed="${state.yearsHl === "compare"}">Comparison years</button>
          <button type="button" data-hl="enso" aria-pressed="${state.yearsHl === "enso"}">El Niño / La Niña</button>
        </div></div>
      <div class="enso-key" id="enso-key"></div>
      <div id="years-chart"><div class="skeleton-chart" style="height:170px"></div></div>
      <p class="enso-sum" id="enso-sum"></p>
      <p class="note" id="years-note"></p>
    </section>`;
}

function forecastPanel(x, where) {
  const fc = x.fc;
  return html`<section class="panel" aria-labelledby="h-fc">
        <div class="panel-head"><h2 id="h-fc">Forecast snowfall</h2>
          <span class="sub">72 h <strong>${fc72(x)}</strong> · 7 days <strong>${fmtIn(fc?.s7, 0)}</strong></span></div>
        <div id="fc-chart"><div class="skeleton-chart" style="height:170px"></div></div>
        <div class="scroll-x">${fc ? dailyTable(fc) : ""}</div>
        <p class="note">NWS gridded forecast for the ${fc?.elevFt ? `${fc.elevFt.toLocaleString()} ft` : ""} grid cell ${where}${fc?.updated ? `, issued ${ago(fc.updated)}` : ""}. Bars are 6-hour amounts.</p>
      </section>`;
}

function wireForecast(x) {
  loadGrid(x).then((g) => forecastBars($("#fc-chart"), { periods: g.snow, aria: `Six-hour forecast snowfall for ${x.name}` }))
    .catch(() => { $("#fc-chart").innerHTML = '<p class="muted">Hourly forecast unavailable right now (NWS API). Daily totals below.</p>'; });
}

const noAvy = html`<section class="panel"><div class="panel-head"><h2>Avalanche</h2></div><p class="muted">Not inside an avalanche center’s forecast zone.</p></section>`;

function dailyTable(fc) {
  const d = fc.days;
  const row = (label, f) => html`<tr><th scope="row">${label}</th>${d.map((x) => html`<td>${f(x)}</td>`)}</tr>`;
  return html`<table class="daily"><thead><tr><th></th>${d.map((x, i) => html`<th scope="col">${i === 0 ? "Today" : dow(x.date)}</th>`)}</tr></thead>
    <tbody>
      ${row("Snow", (x) => html`<span class="snowv">${x.snow == null ? "—" : x.snow < 0.1 ? "0" : fmt(x.snow, x.snow < 10 ? 1 : 0)}</span>`)}
      ${row("High / low °F", (x) => x.hi == null ? "—" : `${x.hi}/${x.lo}`)}
      ${row("Snow level ft", (x) => x.lvl == null ? "—" : x.lvl < 1000 ? "<1,000" : x.lvl.toLocaleString())}
      ${row("Gusts mph", (x) => x.gust ?? "—")}
      ${row("Precip chance", (x) => x.pop == null ? "—" : `${x.pop}%`)}
    </tbody></table>`;
}

function avyPanel(z) {
  const lvl = z.level > 0 ? z.level : 0;
  return html`<section class="panel avy-panel" data-level="${lvl}" style="--dc:${lvl ? DANGER_COLORS[lvl] : "var(--line)"}" aria-labelledby="h-avy">
    <div class="panel-head"><h2 id="h-avy">Avalanche danger</h2><span class="sub">${z.center}</span></div>
    <div class="danger-big"><span class="lvl">${lvl || "–"}</span>${lvl ? DANGER_NAMES[lvl] : "No rating"} <span class="muted" style="font-weight:500;font-size:14px">· ${z.name}</span></div>
    ${z.advice ? html`<p>${z.advice}</p>` : ""}
    ${z.warning ? html`<p><strong>Avalanche warning in effect.</strong></p>` : ""}
    <p style="font-size:12.5px">${z.end ? `Valid until ${new Date(z.end + "Z").toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}. ` : ""}This is the overall rating; danger changes with elevation and aspect.</p>
    <p><a class="btn" href="${z.link}" target="_blank" rel="noopener">Read the full forecast <svg aria-hidden="true"><use href="#i-ext"/></svg></a></p>
  </section>`;
}

// ---------------------------------------------------------------- history-driven parts
function lastIndex(arr) { if (!arr) return -1; for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return i; return -1; }

function renderHistory(s, hist) {
  const el = state.metric;
  const band = hist.band[el];
  const cur = hist.years[hist.currentWY]?.[el];
  const idx = lastIndex(cur);
  const town = s.kind === "town";
  const unitWord = el === "swe" ? (town ? "snowfall since Oct 1" : "snow water equivalent") : "snow depth";
  const digits = el === "swe" ? 1 : 0;

  // default comparison: last year
  if (state.compare[s.id] == null) state.compare[s.id] = band.years.includes(hist.currentWY - 1) ? [hist.currentWY - 1] : [];
  const comps = state.compare[s.id];

  // ----- KPIs (always SWE-based, matching NRCS) -----
  const sweB = hist.band.swe, sweCur = hist.years[hist.currentWY]?.swe, si = lastIndex(sweCur);
  if (town && si >= 0) {
    const v = sweCur[si];
    const vals = Object.entries(hist.years).filter(([wy]) => sweB.years.includes(Number(wy)) || Number(wy) === hist.currentWY)
      .map(([wy, y]) => [Number(wy), y.swe?.[si]]).filter(([, x]) => x != null);
    const rank = vals.filter(([, x]) => x > v).length + 1;
    const lower = vals.filter(([wy, x]) => wy !== hist.currentWY && x < v).length;
    setKpi("rank", `${ordinal(rank)}<small> of ${vals.length}</small>`,
      `snowfall since Oct 1 · more than ${Math.round((lower / Math.max(1, vals.length - 1)) * 100)}% of winters since ${vals[0] ? seasonLabel(vals[0][0]) : ""}`);
  } else if (si >= 0) {
    const v = sweCur[si];
    const vals = Object.entries(hist.years).map(([wy, y]) => [Number(wy), y.swe?.[si]]).filter(([, x]) => x != null);
    const rank = vals.filter(([, x]) => x > v).length + 1;
    const lowerYears = vals.filter(([wy, x]) => wy !== hist.currentWY && x < v).length;
    const pctile = Math.round((lowerYears / Math.max(1, vals.length - 1)) * 100);
    setKpi("rank", `${ordinal(rank)}<small> of ${vals.length}</small>`, `higher than ${pctile}% of winters since ${vals[0] ? seasonLabel(vals[0][0]) : ""}`);
    const med = sweB.median;
    let pk = 0; med.forEach((x, i) => { if (x != null && x > (med[pk] ?? -1)) pk = i; });
    const need = med[pk] - v;
    setKpi("peak", `${fmt(med[pk], 1)}<small>″ SWE</small>`, `around ${wyLabel(pk)} · ${need > 0 ? `${fmt(need, 1)}″ more needed` : "already reached"}`);
    if (si < pk && v > 0) {
      let j = med.findIndex((x, i) => i <= pk && x != null && x >= v);
      if (j < 0) j = pk;
      const diff = j - si;
      setKpi("pace", diff === 0 ? "On pace" : `${Math.abs(diff)}<small> days ${diff > 0 ? "ahead" : "behind"}</small>`,
        diff === 0 ? "matches the median for today" : `median reaches today’s ${fmt(v, 1)}″ on ${wyLabel(j)}`);
    } else {
      setKpi("pace", si >= pk ? "Melt season" : "—", si >= pk ? "past the usual peak date" : "");
    }
  }

  // ----- comparison chips -----
  const yearsWith = band.years;
  const todayVals = yearsWith.map((wy) => [wy, hist.years[wy][el]?.[idx]]).filter(([, v]) => v != null);
  const lowest = todayVals.reduce((a, b) => (b[1] < a[1] ? b : a), todayVals[0] || [null, Infinity])[0];
  const highest = todayVals.reduce((a, b) => (b[1] > a[1] ? b : a), todayVals[0] || [null, -Infinity])[0];
  const box = $("#compare");
  const colorOf = (wy) => COMPARE_COLORS[comps.indexOf(wy)];
  const quick = [[hist.currentWY - 1, "Last year"], [lowest, "Lowest"], [highest, "Highest"]].filter(([wy]) => wy && !comps.includes(wy));
  box.innerHTML = html`
    <span class="toolbar-label">Compare:</span>
    ${comps.map((wy) => html`<span class="chip" style="--c:${colorOf(wy)}"><span class="ln"></span>${seasonLabel(wy)}<button type="button" data-rm="${wy}" aria-label="Remove ${seasonLabel(wy)}"><svg><use href="#i-close"/></svg></button></span>`)}
    ${comps.length < MAX_COMPARE ? html`
      ${quick.map(([wy, l]) => html`<button class="chip add" type="button" data-add="${wy}">+ ${l} (${seasonLabel(wy)})</button>`)}
      <label><span class="sr-only">Add a year</span><select class="select" id="add-year"><option value="">+ Pick a winter…</option>
        ${[...yearsWith].reverse().filter((wy) => !comps.includes(wy)).map((wy) => html`<option value="${wy}">${seasonLabel(wy)}</option>`)}</select></label>` : html`<span class="muted" style="font-size:12.5px">Up to ${MAX_COMPARE} years</span>`}`.s;
  const rerender = () => renderHistory(s, hist);
  $$("[data-rm]", box).forEach((b) => b.addEventListener("click", () => { state.compare[s.id] = comps.filter((x) => x !== Number(b.dataset.rm)); rerender(); }));
  $$("[data-add]", box).forEach((b) => b.addEventListener("click", () => toggleYear(s, Number(b.dataset.add), rerender)));
  $("#add-year", box)?.addEventListener("change", (e) => { if (e.target.value) toggleYear(s, Number(e.target.value), rerender); });

  // ----- season chart -----
  const series = [
    ...comps.map((wy) => ({ key: wy, label: seasonLabel(wy), color: colorOf(wy), values: hist.years[wy]?.[el] || [] })),
    ...(cur ? [{ key: hist.currentWY, label: "This winter", color: "var(--s1)", values: cur, current: true }] : []),
  ];
  $("#season-legend").innerHTML = html`
    <span><i class="ln thick" style="--c:var(--s1)"></i>This winter (${seasonLabel(hist.currentWY)})</span>
    ${comps.map((wy) => html`<span><i class="ln" style="--c:${colorOf(wy)}"></i>${seasonLabel(wy)}</span>`)}
    <span><i class="ln med"></i>Median</span>
    <span><i class="bx"></i>Typical range (10–90% of years)</span>`.s;
  if (!band.years.length) {
    $("#season-chart").innerHTML = '<p class="muted">Not enough past years at this station for comparisons.</p>';
  } else {
    seasonChart($("#season-chart"), {
      series, band: { p10: band.p10, p90: band.p90 }, median: band.median, lastIdx: idx, digits,
      aria: `${unitWord} through the water year for ${s.name}. Use left and right arrow keys to read values.`,
    });
  }
  $("#season-note").textContent = (town ? `${s.obs.name} observer, winter ${seasonLabel(hist.currentWY)}: ${unitWord} in inches. ` : `Winter ${seasonLabel(hist.currentWY)} (Oct 1 – Sep 30), ${unitWord} in inches. `) +
    `Range from ${band.years.length} complete winters (${band.years[0] ? seasonLabel(band.years[0]) : "—"} to ${band.years.length ? seasonLabel(band.years.at(-1)) : "—"}). ` +
    (el === "swe" && band.official ? "Median is the NRCS 1991–2020 normal." : "Median computed from 1991–2020 where available, otherwise the full record.") +
    (town ? " Winters with many missing reports are left out." : "");

  // ----- table view (1st & 15th of each month) -----
  const rows = [];
  for (let i = 0; i < 304; i++) if (["01", "15"].includes(wyLabel(i).split(" ")[1]?.padStart(2, "0"))) rows.push(i);
  $("#season-table").innerHTML = html`<table class="data" style="margin-top:8px"><thead><tr><th class="l">Date</th><th>This winter</th>
    ${comps.map((wy) => html`<th>${seasonLabel(wy)}</th>`)}<th>Median</th><th>10%</th><th>90%</th></tr></thead><tbody>
    ${rows.map((i) => html`<tr><td class="l">${wyLabel(i)}</td><td>${fmt(cur?.[i], digits)}</td>
      ${comps.map((wy) => html`<td>${fmt(hist.years[wy]?.[el]?.[i], digits)}</td>`)}
      <td>${fmt(band.median[i], digits)}</td><td>${fmt(band.p10[i], digits)}</td><td>${fmt(band.p90[i], digits)}</td></tr>`)}
    </tbody></table>`.s;

  // ----- this date, every year -----
  const bi = idx >= 0 ? idx : wyIndex(new Date().toISOString().slice(0, 10));
  const bars = Object.keys(hist.years).map(Number).sort().map((wy) => ({
    key: wy, label: seasonLabel(wy), short: seasonShort(wy), value: hist.years[wy][el]?.[bi] ?? null, current: wy === hist.currentWY, color: comps.includes(wy) ? colorOf(wy) : null,
    enso: state.data.enso?.[wy] || null,
  })).filter((b) => b.value != null || b.current);
  const day = wyLabel(bi);
  const [title, what] = town
    ? (el === "swe" ? [`Snowfall Oct 1 – ${day}, every winter`, "total new snow that fell from Oct 1 through this date"]
                    : [`Snow on the ground on ${day}, every winter`, "depth of snow on the ground that day"])
    : (el === "swe" ? [`Snowpack on ${day}, every winter`, "snow water equivalent: the water held in the snowpack that day"]
                    : [`Snowpack depth on ${day}, every winter`, "depth of the snowpack on the ground that day"]);
  $("#h-years").textContent = title;
  $("#years-sub").textContent = `Inches · ${what} · ${bars.length} winters`;
  const hl = state.yearsHl;
  const phaseRefs = renderEnso(bars, hist, unitWord, bi, hl);
  $("#years-note").textContent = hl === "enso"
    ? "Bars colored by that winter’s El Niño / La Niña phase (NOAA Oceanic Niño Index, Dec–Feb, ±0.5 °C or more); paler = weak event. Hover a bar for its strength. Dashed lines: median for each phase. This winter is outlined."
    : "Tap a winter to add it to (or remove it from) the season chart above. Dashed line: median for the date. Switch Highlight to color the bars by El Niño / La Niña.";
  $$("[data-hl]").forEach((b) => { b.setAttribute("aria-pressed", b.dataset.hl === hl); b.onclick = () => { state.yearsHl = b.dataset.hl; store.set("yearsHl", state.yearsHl); rerender(); }; });
  yearBars($("#years-chart"), {
    bars, mode: hl, phaseRefs,
    ref: band.median[bi] != null ? { value: band.median[bi], label: "Median" } : null,
    aria: `${title}. ${what}, inches, for each winter`,
    onToggle: (wy) => toggleYear(s, wy, rerender),
  });
}

// Sentence comparing phases, the key for enso mode, and per-phase medians (returned for the chart).
function renderEnso(bars, hist, unitWord, bi, hl) {
  const key = $("#enso-key"), sum = $("#enso-sum");
  if (!key) return [];
  if (!bars.some((b) => b.enso)) { key.textContent = ""; sum.textContent = ""; return []; }
  const med = (arr) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); const k = (a.length - 1) / 2; return (a[Math.floor(k)] + a[Math.ceil(k)]) / 2; };
  const past = bars.filter((b) => !b.current && b.value != null && b.enso);
  const by = (ph) => past.filter((b) => b.enso.phase === ph).map((b) => b.value);
  const groups = [["nino", "El Niño"], ["neutral", "Neutral"], ["nina", "La Niña"]].map(([ph, l]) => ({ ph, l, v: med(by(ph)), n: by(ph).length }));
  const cur = state.data.enso?.[hist.currentWY];
  const d = state.metric === "swe" ? 1 : 0;
  key.innerHTML = hl === "enso" ? html`<span><i style="--c:var(--nino)"></i>El Niño</span><span><i style="--c:var(--nina)"></i>La Niña</span>
    <span><i style="--c:var(--neutral)"></i>Neutral</span><span class="muted">paler = weak event</span><span><i class="ln" style="--c:var(--ink-2)"></i>Phase medians</span><span><i class="outline"></i>This winter</span>`.s : "";
  const word = unitWord.replace(" since Oct 1", " to date");
  sum.innerHTML = html`Median ${word} on ${wyLabel(bi)}:
    ${groups.filter((g) => g.v != null).map((g, i) => html`${i ? " · " : ""}${hl === "enso" ? html`<i class="ph-dot ph-${g.ph}"></i>` : ""}${g.l} winters <b>${fmt(g.v, d)}″</b> <span class="muted">(${g.n})</span>`)}.
    ${cur ? html` This winter: <b>${ensoLabel(cur)}</b>${cur.partial ? html` <span class="muted">(ONI ${cur.oni > 0 ? "+" : ""}${cur.oni.toFixed(1)} for ${cur.partial}, so far)</span>` : ""}.` : ""}`.s;
  return groups.filter((g) => g.v != null && g.n >= 3).map((g) => ({ phase: g.ph, value: g.v, label: `${g.l} median` }));
}

function toggleYear(s, wy, rerender) {
  const c = state.compare[s.id];
  if (c.includes(wy)) state.compare[s.id] = c.filter((x) => x !== wy);
  else if (c.length < MAX_COMPARE) state.compare[s.id] = [...c, wy];
  rerender();
}

function setKpi(k, value, sub) {
  const el = document.querySelector(`.kpi[data-k="${k}"]`);
  if (!el) return;
  el.querySelector(".value").innerHTML = value;     // value strings are built here from numbers only
  el.querySelector(".sub").textContent = sub;
}

boot();
