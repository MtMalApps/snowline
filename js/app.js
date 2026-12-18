// Snowline — app shell, router, overview + station views.
import { html, raw, esc, $, $$, fmt, fmtIn, signed, ordinal, fmtDate, dow, ago, store, transition,
  wyLabel, wyIndex, WY_DAYS, seasonLabel, seasonShort } from "./util.js";
import { loadOverview, loadHistory, loadGrid, favorites, nrcsReportUrl, nwsPointUrl, nwsWinterUrl, nwsDiscussionUrl } from "./data.js";
import { seasonChart, yearBars, forecastBars } from "./charts.js";

// ---------------------------------------------------------------- constants
const FC_BAR_MAX_IN = 12;          // card mini-bars: full height = 12" in a day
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
  view: store.get("view", "cards"),       // cards | table | map
  sort: store.get("sort", "area"),        // area | snow | pct | depth
  area: store.get("area", "all"),
  q: "",
  tableSort: { key: "s72", dir: -1 },
  mapMetric: store.get("mapMetric", "s72"),
  compare: {},                            // stationId -> [wy,...]
  metric: "swe",
};

// ---------------------------------------------------------------- helpers
const pctColor = (p) => p == null ? "var(--line)" : p < 70 ? "var(--div-neg2)" : p < 90 ? "var(--div-neg1)"
  : p <= 110 ? "var(--div-mid)" : p <= 130 ? "var(--div-pos1)" : "var(--div-pos2)";
const areaName = (id) => state.data.areas.find((a) => a.id === id)?.name ?? id;
const fmtElev = (ft) => `${Number(ft).toLocaleString()} ft`;
const dangerPill = (z, withZone = true) => {
  if (!z) return "";
  const lvl = z.level > 0 ? z.level : null;
  return html`<a class="danger" data-level="${lvl ?? 0}" href="${z.link}" target="_blank" rel="noopener"
      style="--dc:${lvl ? DANGER_COLORS[lvl] : "var(--line)"}" title="${z.center}: ${z.name}">
    <span class="lvl">${lvl ?? "–"}</span>${lvl ? DANGER_NAMES[lvl] : "No rating"}${withZone ? html`<span class="zn">· ${z.name}</span>` : ""}</a>`;
};
const topDanger = (stations) => stations.reduce((m, s) => Math.max(m, s.zone?.level ?? 0), 0);

// ---------------------------------------------------------------- theme
const THEMES = ["auto", "light", "dark"];
function applyTheme(t) {
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  store.set("theme", t === "auto" ? null : t);
  const btn = $("#theme");
  btn.querySelector("use").setAttribute("href", t === "dark" ? "#i-moon" : t === "light" ? "#i-sun" : "#i-auto");
  btn.setAttribute("aria-label", `Theme: ${t}. Click to change.`);
  btn.title = `Theme: ${t}`;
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
  if ($("#view").dataset.page === "overview") state.overviewScroll = scrollY;   // remember list position
  if (m) renderStation(decodeURIComponent(m[1]));
  else renderOverview();
}

// ================================================================ OVERVIEW
function filtered() {
  const q = state.q.trim().toLowerCase();
  return state.data.stations.filter((s) =>
    (state.area === "all" || s.area === state.area) &&
    (!q || s.name.toLowerCase().includes(q) || areaName(s.area).toLowerCase().includes(q) || (s.zone?.name || "").toLowerCase().includes(q)));
}

function renderOverview() {
  document.title = "Snowline · Montana & Idaho snow";
  const d = state.data;
  const view = $("#view");
  const prevScroll = view.dataset.page === "overview" ? scrollY : view.dataset.page === "station" ? state.overviewScroll : null;
  view.dataset.page = "overview";

  const withPct = d.stations.filter((s) => s.pct != null).map((s) => s.pct).sort((a, b) => a - b);
  const regionPct = withPct.length ? withPct[Math.floor(withPct.length / 2)] : null;
  const below = withPct.filter((p) => p < 90).length, above = withPct.filter((p) => p > 110).length;
  const biggest = [...d.stations].filter((s) => s.fc?.s72 != null).sort((a, b) => b.fc.s72 - a.fc.s72)[0];
  const deepest = [...d.stations].filter((s) => s.sn.depth != null).sort((a, b) => b.sn.depth - a.sn.depth)[0];
  const rated = d.zones.filter((z) => z.level > 0);
  const maxLvl = rated.reduce((m, z) => Math.max(m, z.level), 0);
  const atMax = rated.filter((z) => z.level === maxLvl);

  const alertEvents = [...new Set(d.alerts.map((a) => a.event))];

  view.innerHTML = html`
    ${d.alerts.length ? html`
      <button class="alert-banner" type="button" id="alerts-btn">
        <svg aria-hidden="true"><use href="#i-alert"/></svg>
        <span class="ab-text"><strong>${d.alerts.length} active winter alert${d.alerts.length > 1 ? "s" : ""}</strong>
          <span>${alertEvents.slice(0, 4).join(" · ")}${alertEvents.length > 4 ? " …" : ""}</span></span>
        <svg class="chev" aria-hidden="true"><use href="#i-chev"/></svg>
      </button>` : ""}

    <section class="stats" aria-label="Region summary">
      <div class="stat">
        <span class="label">Snowpack, typical station</span>
        <span class="value">${regionPct ?? "—"}<small>% of median</small></span>
        <span class="sub">${below} stations below 90% · ${above} above 110%</span>
      </div>
      <div class="stat">
        <span class="label">Most snow in next 72 hours</span>
        <span class="value">${biggest ? fmt(biggest.fc.s72, 0) : "—"}<small>″</small></span>
        <span class="sub">${biggest ? html`<a href="#/s/${encodeURIComponent(biggest.id)}">${biggest.name}</a> · ${areaName(biggest.area)}` : ""}</span>
      </div>
      <div class="stat">
        <span class="label">Highest avalanche danger</span>
        <span class="value">${maxLvl ? DANGER_NAMES[maxLvl] : "—"}</span>
        <span class="sub">${maxLvl ? `${atMax.length} of ${rated.length} rated zones · ${[...new Set(atMax.map((z) => z.centerId))].join(", ")}` : "No ratings issued"}</span>
      </div>
      <div class="stat">
        <span class="label">Deepest snow</span>
        <span class="value">${deepest ? deepest.sn.depth : "—"}<small>″</small></span>
        <span class="sub">${deepest ? html`<a href="#/s/${encodeURIComponent(deepest.id)}">${deepest.name}</a> · ${fmtElev(deepest.elev)}` : ""}</span>
      </div>
    </section>

    <div class="toolbar" role="search">
      <label class="search"><svg aria-hidden="true"><use href="#i-search"/></svg>
        <span class="sr-only">Search stations</span>
        <input id="q" type="search" placeholder="Search stations or areas" value="${state.q}" autocomplete="off"></label>
      <label><span class="sr-only">Area</span>
        <select class="select" id="area">
          <option value="all">All areas</option>
          ${d.areas.map((a) => html`<option value="${a.id}" ${state.area === a.id ? raw("selected") : ""}>${a.name}</option>`)}
        </select></label>
      ${state.view !== "map" ? html`
      <label><span class="sr-only">Sort by</span>
        <select class="select" id="sort">
          ${[["area", "Group by area"], ["snow", "Most snow coming"], ["pct", "% of median"], ["depth", "Deepest snow"], ["new", "Most new snow (3 days)"]]
            .map(([v, l]) => html`<option value="${v}" ${state.sort === v ? raw("selected") : ""}>${l}</option>`)}
        </select></label>` : ""}
      <span class="spacer"></span>
      <div class="seg" role="group" aria-label="View">
        ${[["cards", "Cards", "i-grid"], ["table", "Table", "i-table"], ["map", "Map", "i-map"]].map(([v, l, ic]) =>
          html`<button type="button" data-view="${v}" aria-pressed="${state.view === v}"><svg aria-hidden="true"><use href="#${ic}"/></svg>${l}</button>`)}
      </div>
    </div>
    <div id="results"></div>`.s;

  $("#q").addEventListener("input", (e) => { state.q = e.target.value; renderResults(); });
  $("#area").addEventListener("change", (e) => { state.area = e.target.value; store.set("area", state.area); renderResults(); });
  $("#sort")?.addEventListener("change", (e) => { state.sort = e.target.value; store.set("sort", state.sort); renderResults(); });
  $$("[data-view]").forEach((b) => b.addEventListener("click", () => {
    state.view = b.dataset.view; store.set("view", state.view); transition(renderOverview);
  }));
  $("#alerts-btn")?.addEventListener("click", () => openAlerts(d.alerts, "Active winter alerts"));
  renderResults();
  if (prevScroll != null) scrollTo(0, prevScroll);
}

function renderResults() {
  const box = $("#results");
  const list = filtered();
  if (state.view === "map") return renderMap(box, list);
  if (state.view === "table") return renderTable(box, list);

  if (!list.length) { box.innerHTML = html`<p class="empty">No stations match “${state.q}”.</p>`.s; return; }
  const favs = favorites.all();
  const favList = list.filter((s) => favs.has(s.id));
  let out = "";
  if (favList.length && state.sort === "area") {
    out += section("favorites", "Favorites", favList, html`<span>${favList.length} station${favList.length > 1 ? "s" : ""}</span>`);
  }
  if (state.sort === "area") {
    for (const a of state.data.areas) {
      const st = list.filter((s) => s.area === a.id);
      if (!st.length) continue;
      const pcts = st.map((s) => s.pct).filter((p) => p != null).sort((x, y) => x - y);
      const med = pcts.length ? pcts[Math.floor(pcts.length / 2)] : null;
      const zones = [...new Map(st.filter((s) => s.zone).map((s) => [s.zone.id, s.zone])).values()];
      const s72 = Math.max(0, ...st.map((s) => s.fc?.s72 ?? 0));
      out += section(a.id, a.name, st, html`
        <span>${med != null ? html`<span class="pct-dot" style="--m:${pctColor(med)}"></span>${med}% of median` : ""}</span>
        <span>Up to ${fmt(s72, 0)}″ next 72 h</span>
        ${zones.some((z) => z.level > 0) ? html`<span class="area-avy">${zones.filter((z) => z.level > 0).map((z) => dangerPill(z))}</span>` : ""}`);
    }
  } else {
    const key = { snow: (s) => s.fc?.s72 ?? -1, pct: (s) => s.pct ?? -1, depth: (s) => s.sn.depth ?? -1, new: (s) => s.sn.d72 ?? -99 }[state.sort];
    const sorted = [...list].sort((a, b) => key(b) - key(a));
    out += section("sorted", { snow: "Most snow in the next 72 hours", pct: "Snowpack, % of median", depth: "Deepest snow", new: "Most new snow, last 3 days" }[state.sort], sorted, html`<span>${sorted.length} stations</span>`);
  }
  box.innerHTML = out;
  bindCards(box);
}

function section(id, title, stations, meta) {
  return html`<section class="section area" id="area-${id}" aria-labelledby="h-${id}">
    <div class="section-head"><h2 id="h-${id}">${title}</h2><div class="meta">${meta}</div></div>
    <div class="cards">${stations.map(card)}</div>
  </section>`.s;
}

function card(s) {
  const sn = s.sn, fc = s.fc;
  const fav = favorites.has(s.id);
  const stale = sn.date && (Date.now() - new Date(sn.date + "T12:00").getTime()) > 3 * 86400e3;
  const days = fc?.days || [];
  const meterW = s.pct == null ? 0 : Math.min(150, s.pct) / 1.5;
  const fcLabel = days.map((d) => `${dow(d.date)} ${d.snow == null ? "no data" : fmt(d.snow, 1) + " inches"}`).join(", ");
  return html`
  <article class="card" data-id="${s.id}">
    <a class="card-link" href="#/s/${encodeURIComponent(s.id)}" aria-label="${s.name} details"></a>
    <div class="card-head">
      <div>
        <h3 class="card-title">${s.name}</h3>
        <div class="card-meta">${fmtElev(s.elev)} · ${s.state}${stale ? html` · <span class="stale">data from ${fmtDate(sn.date)}</span>` : ""}</div>
      </div>
      <button class="icon-btn star" type="button" data-fav="${s.id}" aria-pressed="${fav}" aria-label="${fav ? "Remove from" : "Add to"} favorites"><svg aria-hidden="true"><use href="#i-star"/></svg></button>
    </div>
    <div class="card-now">
      <div class="depth">
        <div class="num">${sn.depth ?? "—"}<small>″</small></div>
        <div class="cap">depth${sn.d24 != null ? html` · <span class="delta">${signed(sn.d24)}</span> 24 h` : ""}${sn.d72 != null ? html` · <span class="delta">${signed(sn.d72)}</span> 3 d` : ""}</div>
      </div>
      <div class="swe">
        <div class="swe-line"><span><strong>${fmtIn(sn.swe)}</strong> <span class="muted">SWE</span></span>
          <span class="pct">${s.pct != null ? `${s.pct}%` : "—"}</span></div>
        <div class="meter" role="img" aria-label="${s.pct != null ? `${s.pct}% of median` : "No median"}"><i style="width:${meterW}%;--m:${pctColor(s.pct)}"></i></div>
        <div class="cap">${s.pct != null ? `of median (${fmtIn(sn.sweMed)})` : "no median for this site"}</div>
      </div>
    </div>
    <div class="fc">
      <div class="fc-head"><span>Forecast snow</span><span>next 72 h <strong>${fc?.s72 != null ? fmtIn(fc.s72, 0) : "—"}</strong> · 7 d ${fc?.s7 != null ? fmtIn(fc.s7, 0) : "—"}</span></div>
      <div class="fc-bars" role="img" aria-label="Daily forecast snowfall: ${fcLabel}">
        ${days.map((d) => {
          const h = d.snow ? Math.max(6, Math.min(100, (d.snow / FC_BAR_MAX_IN) * 100)) : 0;
          return html`<div class="fc-day" title="${dow(d.date)} ${fmtDate(d.date)}: ${d.snow == null ? "—" : fmt(d.snow, 1) + "″"}">
            <div class="fc-bar"><i class="${h ? "" : "zero"}" style="height:${h || 6}%"></i></div>
            <b>${d.snow == null ? "" : d.snow >= 0.5 ? fmt(d.snow, 0) : "–"}</b><span>${dow(d.date).slice(0, 2)}</span></div>`;
        })}
      </div>
    </div>
    ${s.zone || s.alerts.length ? html`<div class="card-foot">
      ${dangerPill(s.zone)}
      ${s.alerts.length ? html`<span class="alert-chip"><svg aria-hidden="true"><use href="#i-alert"/></svg>${s.alerts[0].event}${s.alerts.length > 1 ? ` +${s.alerts.length - 1}` : ""}</span>` : ""}
    </div>` : ""}
  </article>`;
}

function bindCards(root) {
  $$("[data-fav]", root).forEach((b) => b.addEventListener("click", (e) => {
    e.preventDefault();
    const on = favorites.toggle(b.dataset.fav);
    b.setAttribute("aria-pressed", on);
    b.setAttribute("aria-label", `${on ? "Remove from" : "Add to"} favorites`);
    if (state.sort === "area" && state.view === "cards") transition(renderResults);
  }));
}

// ---------------------------------------------------------------- table view
function renderTable(box, list) {
  const cols = [
    ["name", "Station", (s) => s.name, "l"],
    ["area", "Area", (s) => areaName(s.area), "l"],
    ["elev", "Elev ft", (s) => s.elev],
    ["depth", "Depth″", (s) => s.sn.depth],
    ["d72", "Δ 3 d″", (s) => s.sn.d72],
    ["swe", "SWE″", (s) => s.sn.swe],
    ["pct", "% median", (s) => s.pct],
    ["s24", "Fcst 24 h″", (s) => s.fc?.s24],
    ["s72", "Fcst 72 h″", (s) => s.fc?.s72],
    ["s7", "Fcst 7 d″", (s) => s.fc?.s7],
    ["avy", "Avalanche", (s) => s.zone?.level ?? -1],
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
      case "name": return html`<a href="#/s/${encodeURIComponent(s.id)}">${s.name}</a>`;
      case "area": return html`<span class="muted">${areaName(s.area)}</span>`;
      case "elev": return s.elev.toLocaleString();
      case "depth": return s.sn.depth ?? "—";
      case "d72": return signed(s.sn.d72);
      case "swe": return fmt(s.sn.swe, 1);
      case "pct": return s.pct == null ? "—" : html`<span class="pct-dot" style="--m:${pctColor(s.pct)}"></span>${s.pct}%`;
      case "s24": case "s72": case "s7": return s.fc?.[k] == null ? "—" : fmt(s.fc[k], 1);
      case "avy": return s.zone?.level > 0 ? html`${s.zone.level} ${DANGER_NAMES[s.zone.level]}` : html`<span class="muted">—</span>`;
    }
  };
  box.innerHTML = html`<div class="table-wrap"><table class="data">
    <caption class="sr-only">Stations, sortable</caption>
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

// ---------------------------------------------------------------- map view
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

const SEQ = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const MAP_METRICS = {
  s72: { label: "Snow next 72 h", value: (s) => s.fc?.s72,
    color: (v) => v == null ? "#9aa3ad" : SEQ[[0.5, 2, 4, 8, 12, 18, Infinity].findIndex((t) => v < t)],
    legend: [["< 0.5″", SEQ[0]], ["0.5–2″", SEQ[1]], ["2–4″", SEQ[2]], ["4–8″", SEQ[3]], ["8–12″", SEQ[4]], ["12–18″", SEQ[5]], ["18″+", SEQ[6]]] },
  pct: { label: "% of median", value: (s) => s.pct,
    color: (v) => v == null ? "#9aa3ad" : getComputedStyle(document.documentElement).getPropertyValue(pctColor(v).slice(4, -1)).trim(),
    legend: [["< 70%", "--div-neg2"], ["70–89%", "--div-neg1"], ["90–110%", "--div-mid"], ["111–130%", "--div-pos1"], ["> 130%", "--div-pos2"]] },
  avy: { label: "Avalanche danger", value: (s) => s.zone?.level,
    color: (v) => v > 0 ? DANGER_COLORS[v] : "#9aa3ad",
    legend: Object.entries(DANGER_NAMES).map(([k, n]) => [`${k} ${n}`, DANGER_COLORS[k]]) },
};

async function renderMap(box, list) {
  box.innerHTML = html`
    <div class="toolbar" style="position:static;margin:0 0 10px;padding:0;background:none;backdrop-filter:none">
      <span class="toolbar-label">Color by</span>
      <div class="seg" role="group" aria-label="Map color">
        ${Object.entries(MAP_METRICS).map(([k, m]) => html`<button type="button" data-metric="${k}" aria-pressed="${state.mapMetric === k}">${m.label}</button>`)}
      </div>
    </div>
    <div class="map-wrap"><div id="map" role="application" aria-label="Map of SNOTEL stations"></div><div class="map-legend" id="legend"></div></div>
    <p class="note muted" style="font-size:12.5px;margin-top:8px">Tap a station for details. The table view lists the same values.</p>`.s;
  $$("[data-metric]", box).forEach((b) => b.addEventListener("click", () => {
    state.mapMetric = b.dataset.metric; store.set("mapMetric", state.mapMetric); renderMap(box, list);
  }));
  try { await loadLeaflet(); } catch { $("#map").innerHTML = '<p class="empty">Map library failed to load (offline?).</p>'; return; }
  const L = window.L;
  const met = MAP_METRICS[state.mapMetric];
  const map = L.map("map", { zoomControl: true, attributionControl: true, scrollWheelZoom: true });
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 16,
    attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, USGS, NGA, EPA, USDA, NPS',
  }).addTo(map);
  const pts = [];
  const cssVar = (v) => v.startsWith("--") ? getComputedStyle(document.documentElement).getPropertyValue(v).trim() : v;
  for (const s of [...list].sort((a, b) => (met.value(a) ?? -1) - (met.value(b) ?? -1))) {
    const v = met.value(s);
    const mk = L.circleMarker([s.lat, s.lon], { radius: 8, weight: 2, color: "#ffffff", fillColor: met.color(v), fillOpacity: 1 }).addTo(map);
    mk.bindTooltip(s.name, { direction: "top", offset: [0, -6] });
    mk.bindPopup(html`<div class="pop"><h3>${s.name}</h3>
      <div class="r">${fmtElev(s.elev)} · ${areaName(s.area)}</div>
      <div>Depth <b>${s.sn.depth ?? "—"}″</b> · SWE <b>${fmtIn(s.sn.swe)}</b> (${s.pct ?? "—"}% of median)</div>
      <div>Forecast: <b>${fc72(s)}</b> next 72 h · ${fmtIn(s.fc?.s7, 0)} 7 d</div>
      ${s.zone?.level > 0 ? html`<div>Avalanche: <b>${DANGER_NAMES[s.zone.level]}</b> (${s.zone.name})</div>` : ""}
      <a class="go" href="#/s/${encodeURIComponent(s.id)}">Station details →</a></div>`.s);
    pts.push([s.lat, s.lon]);
  }
  if (pts.length) map.fitBounds(pts, { padding: [24, 24], maxZoom: 10 });
  $("#legend").innerHTML = html`<strong>${met.label}</strong>${met.legend.map(([l, c]) => html`<span class="row"><i style="--c:${cssVar(c)}"></i>${l}</span>`)}`.s;
}
const fc72 = (s) => s.fc?.s72 == null ? "—" : fmtIn(s.fc.s72, 0);

// ---------------------------------------------------------------- alerts sheet
function openAlerts(alerts, title) {
  const fmtT = (t) => t ? new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
  $("#sheet-title").textContent = title;
  $("#sheet-body").innerHTML = html`<div class="alert-list">${alerts.map((a) => html`
    <article class="alert-item">
      <h3>${a.event}</h3>
      <div class="when">${a.sender} · until ${fmtT(a.ends)}</div>
      <div class="when">${a.area}</div>
      <details><summary>Full text</summary><pre>${a.description}${a.instruction ? "\n\n" + a.instruction : ""}</pre></details>
    </article>`)}</div>`.s;
  $("#sheet").showModal();
}

// ================================================================ STATION
async function renderStation(id) {
  const s = state.data.stations.find((x) => x.id === id);
  const view = $("#view");
  view.dataset.page = "station";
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
      <p class="note">Tap a winter to add it to (or remove it from) the season chart above. Dashed line: median.</p>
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
  })).filter((b) => b.value != null || b.current);
  $("#years-sub").textContent = `${unitWord} on ${wyLabel(bi)} · ${bars.length} winters`;
  yearBars($("#years-chart"), {
    bars, ref: band.median[bi] != null ? { value: band.median[bi], label: "Median" } : null,
    aria: `${unitWord} on ${wyLabel(bi)} for each year`,
    onToggle: (wy) => toggleYear(s, wy, rerender),
  });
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
