// Snowline — app shell, router, overview + station views.
import { html, raw, esc, $, $$, fmt, fmtIn, signed, ordinal, fmtDate, dow, ago, store, transition,
  wyLabel, wyIndex, WY_DAYS, seasonLabel, seasonShort } from "./util.js";
import { loadOverview, loadHistory, loadGrid, favorites, nrcsReportUrl, nwsPointUrl, nwsWinterUrl, nwsDiscussionUrl } from "./data.js";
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
  mapMetric: store.get("mapMetric", "s72"),
  compare: {},                            // stationId -> [wy,...]
  metric: "swe",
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
  const m = location.hash.match(/^#\/s\/(.+)$/);
  if ($("#view").dataset.page === "overview" && m) state.overviewScroll = { brief: $("#brief")?.scrollTop ?? 0, page: scrollY };
  if (m) renderStation(decodeURIComponent(m[1]));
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

const MAP_METRICS = {
  s72: { label: "Snow 72 h", short: "72 h",
    station: (s) => s.fc?.s72, area: (a) => a.s72max,
    color: (v) => v == null ? "#9aa3ad" : SEQ[binIdx(v, [0.5, 2, 4, 8, 12, 18, Infinity])],
    fmtv: (v) => v == null ? "—" : `${fmt(v, 0)}″`,
    legend: () => [["< ½″", SEQ[0]], ["½–2″", SEQ[1]], ["2–4″", SEQ[2]], ["4–8″", SEQ[3]], ["8–12″", SEQ[4]], ["12–18″", SEQ[5]], ["18″ +", SEQ[6]]] },
  s7: { label: "Snow 7 days", short: "7 d",
    station: (s) => s.fc?.s7, area: (a) => a.s7max,
    color: (v) => v == null ? "#9aa3ad" : SEQ[binIdx(v, [1, 3, 6, 12, 18, 30, Infinity])],
    fmtv: (v) => v == null ? "—" : `${fmt(v, 0)}″`,
    legend: () => [["< 1″", SEQ[0]], ["1–3″", SEQ[1]], ["3–6″", SEQ[2]], ["6–12″", SEQ[3]], ["12–18″", SEQ[4]], ["18–30″", SEQ[5]], ["30″ +", SEQ[6]]] },
  pct: { label: "% of median", short: "% med",
    station: (s) => s.pct, area: (a) => a.pct,
    color: (v) => v == null ? "#9aa3ad" : DIV[isDark() ? "dark" : "light"][pctIdx(v)],
    fmtv: (v) => v == null ? "—" : `${v}%`,
    legend: () => { const d = DIV[isDark() ? "dark" : "light"]; return [["< 70%", d[0]], ["70–89%", d[1]], ["90–110%", d[2]], ["111–130%", d[3]], ["> 130%", d[4]]]; } },
  avy: { label: "Avalanche", short: "Avy",
    station: (s) => s.zone?.level > 0 ? s.zone.level : null, area: (a) => a.avy || null,
    color: (v) => v > 0 ? DANGER_COLORS[v] : "#9aa3ad",
    fmtv: (v) => v > 0 ? DANGER_NAMES[v] : "—",
    legend: () => Object.entries(DANGER_NAMES).map(([k, n]) => [`${k} ${n}`, DANGER_COLORS[k]]) },
};

function areaStats() {
  return state.data.areas.map((a) => {
    const st = state.data.stations.filter((s) => s.area === a.id);
    const pcts = st.map((s) => s.pct).filter((p) => p != null).sort((x, y) => x - y);
    const s72 = st.map((s) => s.fc?.s72).filter((v) => v != null);
    const s7 = st.map((s) => s.fc?.s7).filter((v) => v != null);
    const top = [...st].sort((x, y) => (y.fc?.s72 ?? -1) - (x.fc?.s72 ?? -1))[0];
    return { ...a, stations: st, pct: pcts.length ? pcts[Math.floor(pcts.length / 2)] : null,
      s72min: s72.length ? Math.min(...s72) : null, s72max: s72.length ? Math.max(...s72) : null,
      s7max: s7.length ? Math.max(...s7) : null, avy: st.reduce((m, s) => Math.max(m, s.zone?.level ?? 0), 0), top };
  });
}

function headline(areas) {
  const d = state.data;
  const pcts = d.stations.map((s) => s.pct).filter((p) => p != null).sort((a, b) => a - b);
  const region = pcts.length ? pcts[Math.floor(pcts.length / 2)] : null;
  const ranked = [...areas].filter((a) => a.s72max != null).sort((a, b) => b.s72max - a.s72max);
  const first = ranked[0];
  let lead;
  if (!first || first.s72max < 2) {
    lead = "A quiet stretch: little new snow is forecast anywhere in the next 72 hours.";
  } else {
    const others = ranked.slice(1, 3).filter((a) => a.s72max >= first.s72max * 0.55);
    lead = `Heaviest snow in the next 72 hours: ${first.name}, up to ${fmt(first.s72max, 0)}″ at ${first.top.name}` +
      (others.length ? `, followed by ${others.map((a) => `${a.name} (${fmt(a.s72max, 0)}″)`).join(" and ")}.` : ".");
  }
  const word = region == null ? "" : region < 70 ? "well below" : region < 90 ? "below" : region <= 110 ? "near" : "above";
  const pack = region == null ? "" : ` Snowpack is ${word} normal: the typical station is at ${region}% of median.`;
  return lead + pack;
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

  view.innerHTML = html`
  <div class="split">
    <div class="mapcol">
      <div id="map" role="application" aria-label="Map of mountain areas and SNOTEL stations"></div>
      <div class="map-ctl seg" role="group" aria-label="Map shows">
        ${Object.entries(MAP_METRICS).map(([k, m]) => html`<button type="button" data-metric="${k}" aria-pressed="${state.mapMetric === k}">${m.label}</button>`)}
      </div>
      <div class="map-legend" id="legend"></div>
    </div>

    <div class="brief" id="brief">
      <div class="dateline">${dateline} · data from ${now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · ${d.stations.length} stations</div>
      <h1 class="headline">${headline(areas)}</h1>

      <dl class="facts">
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
          <h2 id="h-areas" class="block-h">Mountain areas</h2>
          <label class="search"><svg aria-hidden="true"><use href="#i-search"/></svg><span class="sr-only">Find a station</span>
            <input id="q" type="search" placeholder="Find a station" value="${state.q}" autocomplete="off"></label>
        </div>
        <div id="areas"></div>
      </section>

      <footer class="brief-foot">
        <p>Snowpack: NRCS SNOTEL, medians are 1991–2020 normals. Forecast: NWS gridded forecast for the 2.5 km cell at each station.
          Avalanche: avalanche.org and regional centers. Not an avalanche forecast; read your local center’s full forecast before entering avalanche terrain.</p>
        <p><button type="button" class="linkish" id="all-table">All stations as a sortable table</button></p>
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
  renderAreas();
  initMap();
  if (state.overviewScroll != null) $("#brief").scrollTop = state.overviewScroll.brief, scrollTo(0, state.overviewScroll.page);
}

function renderAreas() {
  const box = $("#areas");
  const met = MAP_METRICS[state.mapMetric];
  const q = state.q.trim().toLowerCase();
  const favs = favorites.all();
  const stRow = (s) => html`
    <tr class="st-row">
      <td class="l"><button type="button" class="star-sm" data-fav="${s.id}" aria-pressed="${favs.has(s.id)}" aria-label="${favs.has(s.id) ? "Remove from" : "Add to"} favorites"><svg aria-hidden="true"><use href="#i-star"/></svg></button>
        <a href="#/s/${encodeURIComponent(s.id)}">${s.name}</a> <span class="elev">${s.elev.toLocaleString()}′</span></td>
      <td>${s.sn.depth ?? "—"}″</td>
      <td><span class="pct-dot" style="--m:${pctColor(s.pct)}"></span>${s.pct ?? "—"}${s.pct != null ? "%" : ""}</td>
      <td class="strong">${s.fc?.s72 == null ? "—" : fmt(s.fc.s72, 0) + "″"}</td>
      <td>${s.fc?.s7 == null ? "—" : fmt(s.fc.s7, 0) + "″"}</td>
      <td>${s.zone?.level > 0 ? html`<span class="dsq" style="--dc:${DANGER_COLORS[s.zone.level]}" title="${DANGER_NAMES[s.zone.level]}: ${s.zone.name}"></span>${s.zone.level}` : html`<span class="muted">–</span>`}</td>
    </tr>`;
  const head = html`<thead><tr><th class="l" scope="col">Area</th><th scope="col">Depth</th><th scope="col">Snowpack</th>
    <th scope="col">72 h</th><th scope="col">7 d</th><th scope="col">Avy</th></tr></thead>`;

  if (q) {
    const hits = state.data.stations.filter((s) => s.name.toLowerCase().includes(q) || areaName(s.area).toLowerCase().includes(q));
    box.innerHTML = hits.length
      ? html`<table class="areas">${head}<tbody>${hits.map(stRow)}</tbody></table>`.s
      : html`<p class="empty">No stations match “${state.q}”.</p>`.s;
  } else {
    const favList = state.data.stations.filter((s) => favs.has(s.id));
    box.innerHTML = html`<table class="areas">${head}
      ${favList.length ? html`<tbody class="grp open"><tr class="area-row fav"><th class="l" scope="rowgroup" colspan="6">Your stations</th></tr>${favList.map(stRow)}</tbody>` : ""}
      ${state.areas.map((a) => {
        const open = state.selArea === a.id;
        return html`<tbody class="grp ${open ? "open" : ""}" data-area="${a.id}">
          <tr class="area-row" tabindex="0" role="button" aria-expanded="${open}" data-sel="${a.id}">
            <th class="l" scope="rowgroup"><svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg>${a.name}<span class="swatch" style="--c:${met.color(met.area(a))}"></span></th>
            <td></td>
            <td><span class="pct-dot" style="--m:${pctColor(a.pct)}"></span>${a.pct ?? "—"}${a.pct != null ? "%" : ""}</td>
            <td class="strong">${a.s72max == null ? "—" : a.s72max - a.s72min >= 1 ? `${fmt(a.s72min, 0)}–${fmt(a.s72max, 0)}″` : `${fmt(a.s72max, 0)}″`}</td>
            <td>${a.s7max == null ? "—" : `${fmt(a.s7max, 0)}″`}</td>
            <td>${a.avy ? html`<span class="dsq" style="--dc:${DANGER_COLORS[a.avy]}" title="${DANGER_NAMES[a.avy]}"></span>${a.avy}` : html`<span class="muted">–</span>`}</td>
          </tr>
          ${open ? [...a.stations].sort((x, y) => (y.fc?.s72 ?? -1) - (x.fc?.s72 ?? -1)).map(stRow) : ""}
        </tbody>`;
      })}
    </table>
    <p class="note">Area rows show the median snowpack, the range of 72-hour forecasts across its stations, and the highest avalanche rating. Select an area to see its stations.</p>`.s;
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
    const pts = (a ? a.stations : state.data.stations).map((s) => [s.lat, s.lon]);
    state.map.flyToBounds(pts, { padding: [40, 40], maxZoom: a ? 9 : 7, duration: 0.6 });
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
  state.map?.remove(); state.map = null;
  try { await loadLeaflet(); } catch { $("#map").innerHTML = '<p class="empty">Map couldn’t load. Check your connection.</p>'; return; }
  if (!$("#map")) return;
  const L = window.L;
  const map = L.map("map", { zoomControl: false, attributionControl: true, zoomSnap: 0.25 });
  L.control.zoom({ position: "bottomright" }).addTo(map);
  state.map = map;
  map.createPane("labels");
  map.getPane("labels").style.zIndex = 450;            // above area shading, below station dots
  map.getPane("labels").style.pointerEvents = "none";
  state.mapLayers = L.layerGroup().addTo(map);
  map.on("zoomend", drawMapLayers);
  map.on("popupopen", () => $(".mapcol")?.classList.add("pop-open"));
  map.on("popupclose", () => $(".mapcol")?.classList.remove("pop-open"));
  setMapTiles();
  const pts = state.data.stations.map((s) => [s.lat, s.lon]);
  const sel = state.areas.find((a) => a.id === state.selArea);
  map.fitBounds(sel ? sel.stations.map((s) => [s.lat, s.lon]) : pts, { padding: [30, 30], maxZoom: sel ? 9 : 7 });
  drawMapLayers();
}

function setMapTiles() {
  const L = window.L, map = state.map;
  if (!map) return;
  state.tiles?.forEach((t) => t.remove());
  const t = MAP_TILES[isDark() ? "dark" : "light"];
  state.tiles = [
    L.tileLayer(t.base, { maxZoom: 13, maxNativeZoom: 13, attribution: "Esri, USGS, NRCS SNOTEL, NWS, avalanche.org" }).addTo(map),
    L.tileLayer(t.ref, { maxZoom: 16, pane: "labels", opacity: 0.9 }).addTo(map),
  ];
  state.tiles[0].bringToBack();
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

const POP_BAR_MAX_IN = 12;   // popup mini-bars: full height = 12" in a day
function popupHtml(s) {
  const days = s.fc?.days || [];
  return html`<div class="pop"><h3>${s.name}</h3>
    <div class="r">${s.elev.toLocaleString()} ft · ${areaName(s.area)}</div>
    <div class="pop-now">Depth <b>${s.sn.depth ?? "—"}″</b> · SWE <b>${fmtIn(s.sn.swe)}</b> · ${s.pct != null ? html`<b>${s.pct}%</b> of median` : "no median"}
      ${s.zone?.level > 0 ? html`<br>Avalanche <span class="dsq" style="--dc:${DANGER_COLORS[s.zone.level]}"></span><b>${DANGER_NAMES[s.zone.level]}</b> · ${s.zone.name}` : ""}</div>
    ${days.length ? html`<table class="pop-fc" aria-label="7-day forecast">
      <thead><tr><th></th>${days.map((d, i) => html`<th scope="col">${i === 0 ? "Today" : dow(d.date)}</th>`)}</tr></thead>
      <tbody>
        <tr class="bars"><th></th>${days.map((d) => html`<td><i style="height:${d.snow ? Math.max(8, Math.min(100, d.snow / POP_BAR_MAX_IN * 100)) : 0}%"></i></td>`)}</tr>
        <tr><th scope="row">Snow″</th>${days.map((d) => html`<td class="sn">${d.snow == null ? "—" : d.snow < 0.1 ? "0" : fmt(d.snow, d.snow < 10 ? 1 : 0)}</td>`)}</tr>
        <tr><th scope="row">Hi/lo °F</th>${days.map((d) => html`<td>${d.hi == null ? "—" : `${d.hi}/${d.lo}`}</td>`)}</tr>
        <tr><th scope="row">Snow lvl</th>${days.map((d) => html`<td>${d.lvl == null ? "—" : d.lvl < 1000 ? "<1k" : `${(d.lvl / 1000).toFixed(1)}k`}</td>`)}</tr>
        <tr><th scope="row">Gust mph</th>${days.map((d) => html`<td>${d.gust ?? "—"}</td>`)}</tr>
      </tbody></table>
      <div class="r small">72 h <b>${fc72(s)}</b> · 7 days <b>${fmtIn(s.fc?.s7, 0)}</b> · NWS grid ${s.fc?.elevFt ? `${s.fc.elevFt.toLocaleString()} ft` : ""}</div>` : html`<div class="r">No forecast available.</div>`}
    <a class="go" href="#/s/${encodeURIComponent(s.id)}">Station details, history and 6-hour forecast →</a></div>`.s;
}

function drawMapLayers() {
  const L = window.L, map = state.map;
  if (!map) return;
  const met = MAP_METRICS[state.mapMetric];
  const layers = state.mapLayers;
  layers.clearLayers();
  const sel = state.selArea;
  const ink = isDark() ? "#e8ecf0" : "#1d2733";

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
  } else {
    for (const a of state.areas) {
      const v = met.area(a);
      const dim = sel && sel !== a.id;
      const poly = L.polygon(hull(a.stations.map((s) => [s.lat, s.lon])), {
        color: met.color(v), weight: sel === a.id ? 2.5 : 1, opacity: dim ? 0.35 : 0.9,
        fillColor: met.color(v), fillOpacity: dim ? 0.1 : sel === a.id ? 0.14 : 0.38 }).addTo(layers);
      poly.bindTooltip(`${a.name} · ${met.short} ${met.fmtv(v)}`, { sticky: true });
      poly.on("click", () => selectArea(sel === a.id ? null : a.id, false));
    }
  }
  for (const s of state.data.stations) {
    const v = met.station(s);
    const inSel = !sel || s.area === sel;
    const z = map.getZoom();
    const r = (z < 7 ? 3.5 : z < 8 ? 4.5 : 6) * (inSel ? 1 : 0.7);
    const mk = L.circleMarker([s.lat, s.lon], { radius: r, weight: z < 7 ? 1 : 1.5, color: ink,
      opacity: inSel ? (v == null ? 0.45 : 0.9) : 0.35, fillColor: met.color(v),
      fillOpacity: v == null ? 0 : inSel ? 1 : 0.4 }).addTo(layers);
    if (sel && inSel) mk.bindTooltip(`${s.name} ${met.fmtv(v)}`, { permanent: true, direction: "right", offset: [6, 0], className: "st-label" });
    else mk.bindTooltip(`${s.name} · ${met.fmtv(v)}`, { direction: "top", offset: [0, -4] });
    mk.bindPopup(() => popupHtml(s), { maxWidth: 360, minWidth: 280, autoPanPaddingTopLeft: [10, 60], autoPanPaddingBottomRight: [10, 20] });
  }
  $("#legend").innerHTML = html`<span class="lg-t">${met.label}</span>${met.legend().map(([l, c]) => html`<span class="row"><i style="--c:${c}"></i>${l}</span>`)}`.s;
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

    ${s.alerts.length ? html`<section class="panel" aria-labelledby="h-alerts">
      <div class="panel-head"><h2 id="h-alerts">Active alerts</h2></div>
      <div class="alert-list">${s.alerts.map((a) => html`<details class="alert-item"><summary class="alert-sum"><h3>${a.event}</h3>
        <span class="when">until ${new Date(a.ends).toLocaleString(undefined, { weekday: "short", hour: "numeric" })}</span></summary>
        <pre>${a.description}${a.instruction ? "\n\n" + a.instruction : ""}</pre></details>`)}</div>
    </section>` : ""}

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
      <section class="panel" aria-labelledby="h-fc">
        <div class="panel-head"><h2 id="h-fc">Forecast snowfall</h2>
          <span class="sub">72 h <strong>${fc72(s)}</strong> · 7 days <strong>${fmtIn(fc?.s7, 0)}</strong></span></div>
        <div id="fc-chart"><div class="skeleton-chart" style="height:170px"></div></div>
        <div class="scroll-x">${fc ? dailyTable(fc) : ""}</div>
        <p class="note">NWS gridded forecast for the ${fc?.elevFt ? `${fc.elevFt.toLocaleString()} ft` : ""} grid cell at this station${fc?.updated ? `, issued ${ago(fc.updated)}` : ""}. Bars are 6-hour amounts.</p>
      </section>
      ${s.zone ? avyPanel(s.zone) : html`<section class="panel"><div class="panel-head"><h2>Avalanche</h2></div><p class="muted">This station isn’t inside an avalanche center’s forecast zone.</p></section>`}
    </div>

    <section class="panel" aria-labelledby="h-season">
      <div class="panel-head"><h2 id="h-season">This season vs. past years</h2>
        <div class="seg" role="group" aria-label="Measure">
          <button type="button" data-metric="swe" aria-pressed="${state.metric === "swe"}">Water (SWE)</button>
          <button type="button" data-metric="depth" aria-pressed="${state.metric === "depth"}">Snow depth</button>
        </div></div>
      <div class="chips" id="compare"></div>
      <div class="legend" id="season-legend"></div>
      <div id="season-chart"><div class="skeleton-chart"></div></div>
      <p class="note" id="season-note"></p>
      <details style="margin-top:8px"><summary class="muted" style="cursor:pointer;font-size:13px">Show as table</summary><div class="scroll-x" id="season-table"></div></details>
    </section>

    <section class="panel" aria-labelledby="h-years">
      <div class="panel-head"><h2 id="h-years">This date, every year</h2><span class="sub" id="years-sub"></span></div>
      <div id="years-chart"><div class="skeleton-chart" style="height:170px"></div></div>
      <div class="enso-key" id="enso-key"></div>
      <p class="enso-sum" id="enso-sum"></p>
      <p class="note">Tap a winter to add it to (or remove it from) the season chart above. Dashed line: median.
        Strip under the bars: El Niño or La Niña from NOAA’s Oceanic Niño Index for that December–February (±0.5 °C or more; paler = weak).</p>
    </section>`.s;

  $("[data-fav]", view).addEventListener("click", (e) => {
    const on = favorites.toggle(s.id);
    e.currentTarget.setAttribute("aria-pressed", on);
  });

  // live 6-hour forecast
  loadGrid(s).then((g) => forecastBars($("#fc-chart"), { periods: g.snow, aria: `Six-hour forecast snowfall for ${s.name}` }))
    .catch(() => { $("#fc-chart").innerHTML = '<p class="muted">Hourly forecast unavailable right now (NWS API). Daily totals below.</p>'; });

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
  const unitWord = el === "swe" ? "snow water equivalent" : "snow depth";
  const digits = el === "swe" ? 1 : 0;

  // default comparison: last year
  if (state.compare[s.id] == null) state.compare[s.id] = band.years.includes(hist.currentWY - 1) ? [hist.currentWY - 1] : [];
  const comps = state.compare[s.id];

  // ----- KPIs (always SWE-based, matching NRCS) -----
  const sweB = hist.band.swe, sweCur = hist.years[hist.currentWY]?.swe, si = lastIndex(sweCur);
  if (si >= 0) {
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
  $("#season-note").textContent = `Winter ${seasonLabel(hist.currentWY)} (Oct 1 – Sep 30), ${unitWord} in inches. ` +
    `Range from ${band.years.length} complete winters (${band.years[0] ? seasonLabel(band.years[0]) : "—"} to ${band.years.length ? seasonLabel(band.years.at(-1)) : "—"}). ` +
    (el === "swe" && band.official ? "Median is the NRCS 1991–2020 normal." : "Median computed from 1991–2020 where available, otherwise the full record.");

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
  renderEnso(bars, hist, unitWord, bi);
  $("#years-sub").textContent = `${unitWord} on ${wyLabel(bi)} · ${bars.length} winters`;
  yearBars($("#years-chart"), {
    bars, ref: band.median[bi] != null ? { value: band.median[bi], label: "Median" } : null,
    aria: `${unitWord} on ${wyLabel(bi)} for each year`,
    onToggle: (wy) => toggleYear(s, wy, rerender),
  });
}

function renderEnso(bars, hist, unitWord, bi) {
  const key = $("#enso-key"), sum = $("#enso-sum");
  if (!key) return;
  if (!bars.some((b) => b.enso)) { key.textContent = ""; sum.textContent = ""; return; }
  key.innerHTML = html`<span><i style="--c:var(--nino)"></i>El Niño</span><span><i style="--c:var(--nina)"></i>La Niña</span>
    <span class="muted">no strip = neutral</span>`.s;
  const med = (arr) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); const k = (a.length - 1) / 2; return (a[Math.floor(k)] + a[Math.ceil(k)]) / 2; };
  const past = bars.filter((b) => !b.current && b.value != null && b.enso);
  const by = (ph) => past.filter((b) => b.enso.phase === ph).map((b) => b.value);
  const groups = [["nino", "El Niño"], ["neutral", "neutral"], ["nina", "La Niña"]].map(([ph, l]) => [l, med(by(ph)), by(ph).length]);
  const cur = state.data.enso?.[hist.currentWY];
  const d = state.metric === "swe" ? 1 : 0;
  sum.innerHTML = html`Median ${unitWord} on ${wyLabel(bi)}:
    ${groups.filter(([, v]) => v != null).map(([l, v, n], i) => html`${i ? " · " : ""}${l} winters <b>${fmt(v, d)}″</b> <span class="muted">(${n})</span>`)}.
    ${cur ? html` This winter: <b>${ensoLabel(cur)}</b>${cur.partial ? html` <span class="muted">(ONI ${cur.oni > 0 ? "+" : ""}${cur.oni.toFixed(1)} for ${cur.partial}, so far)</span>` : ""}.` : ""}`.s;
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
