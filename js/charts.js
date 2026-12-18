// Hand-built SVG charts: season curve, "this date every year" bars, 6-hour forecast bars.
// All charts: hairline grid, thin marks, crosshair/per-mark tooltips, keyboard support,
// re-render on resize. Tooltip text is set with textContent (API strings are untrusted).
import { WY_MONTH_STARTS, wyMonthName, wyLabel, fmt } from "./util.js";

const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  parent?.appendChild(n);
  return n;
};

function niceTicks(max, target = 4) {
  if (!max || max <= 0) return { max: 1, ticks: [0, 1] };
  const raw = max / target, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return { max: top, ticks };
}

// Shared frame: wrapper with tooltip + resize observer that calls draw(width).
function frame(container, draw) {
  container.classList.add("chart");
  container.replaceChildren();
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.setAttribute("role", "status");
  tip.hidden = true;
  let lastW = 0;
  const ro = new ResizeObserver(([e]) => {
    const w = Math.round(e.contentRect.width);
    if (w && w !== lastW) { lastW = w; container.querySelector("svg")?.remove(); draw(w, tip); }
  });
  container.append(tip);
  ro.observe(container);
  container._ro?.disconnect();
  container._ro = ro;
}

function showTip(tip, container, x, y, rows, title) {
  tip.replaceChildren();
  const h = document.createElement("div"); h.className = "tip-title"; h.textContent = title; tip.append(h);
  for (const r of rows) {
    const row = document.createElement("div"); row.className = "tip-row";
    const key = document.createElement("span"); key.className = "tip-key";
    if (r.color) key.style.setProperty("--c", r.color); else key.classList.add("none");
    if (r.band) key.classList.add("band");
    const v = document.createElement("strong"); v.textContent = r.value;
    const l = document.createElement("span"); l.className = "tip-label"; l.textContent = r.label;
    row.append(key, v, l); tip.append(row);
  }
  tip.hidden = false;
  const cw = container.clientWidth, tw = tip.offsetWidth;
  const left = x + 14 + tw > cw ? Math.max(0, x - 14 - tw) : x + 14;
  tip.style.transform = `translate(${left}px, ${Math.max(0, y - 10)}px)`;
}

// ============================================================ season chart
// opts: { series:[{key,label,color,values,current}], band:{p10,p90}, median, unit, xEnd }
export function seasonChart(container, opts) {
  frame(container, (W, tip) => {
    const H = W < 520 ? 250 : 320;
    const m = { t: 12, r: W < 520 ? 44 : 64, b: 26, l: 34 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const xEnd = opts.xEnd ?? 303;                 // Jul 31
    const all = [...opts.series.flatMap((s) => s.values.slice(0, xEnd)), ...(opts.band?.p90 || []).slice(0, xEnd),
      ...(opts.median || []).slice(0, xEnd)].filter((v) => v != null);
    const { max, ticks } = niceTicks(Math.max(1, ...all) * 1.04);
    const X = (i) => m.l + (i / xEnd) * iw, Y = (v) => m.t + ih - (v / max) * ih;

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img",
      "aria-label": opts.aria, tabindex: 0, class: "chart-svg" });
    container.prepend(svg);

    const g = svgEl("g", {}, svg);
    for (const t of ticks) {
      svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(t), y2: Y(t), class: t === 0 ? "axis" : "grid" }, g);
      svgEl("text", { x: m.l - 6, y: Y(t), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, g)
        .textContent = t;
    }
    svgEl("text", { x: m.l - 6, y: m.t - 2, class: "tick unit", "text-anchor": "end" }, g).textContent = "";
    WY_MONTH_STARTS.filter((i) => i < xEnd).forEach((i, n) => {
      if (W < 420 && n % 2) return;
      svgEl("line", { x1: X(i), x2: X(i), y1: m.t + ih, y2: m.t + ih + 4, class: "axis" }, g);
      svgEl("text", { x: X(i) + 3, y: H - 8, class: "tick" }, g).textContent = wyMonthName(i);
    });

    const path = (vals, end = xEnd) => {
      let d = "", pen = false;
      for (let i = 0; i < Math.min(end, vals.length); i++) {
        const v = vals[i];
        if (v == null) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`; pen = true;
      }
      return d;
    };

    // 10–90% band
    if (opts.band) {
      const { p10, p90 } = opts.band;
      let d = "";
      const idx = [...Array(xEnd).keys()].filter((i) => p10[i] != null && p90[i] != null);
      if (idx.length) {
        d = idx.map((i, k) => `${k ? "L" : "M"}${X(i).toFixed(1)},${Y(p90[i]).toFixed(1)}`).join("");
        d += idx.reverse().map((i) => `L${X(i).toFixed(1)},${Y(p10[i]).toFixed(1)}`).join("") + "Z";
        svgEl("path", { d, class: "band" }, g);
      }
    }
    if (opts.median) svgEl("path", { d: path(opts.median), class: "median-line" }, g);

    // series: comparisons first, current year on top
    const ordered = [...opts.series].sort((a, b) => (a.current ? 1 : 0) - (b.current ? 1 : 0));
    const ends = [];
    for (const s of ordered) {
      svgEl("path", { d: path(s.values), class: `series${s.current ? " current" : ""}`, style: `--c:${s.color}` }, g);
      let last = -1;
      for (let i = Math.min(xEnd, s.values.length) - 1; i >= 0; i--) if (s.values[i] != null) { last = i; break; }
      if (last >= 0) {
        if (s.current) svgEl("circle", { cx: X(last), cy: Y(s.values[last]), r: 4, class: "end-dot", style: `--c:${s.color}` }, g);
        ends.push({ s, x: X(last), y: Y(s.values[last]), current: s.current });
      }
    }
    // direct labels: current year at its end point; comparison years at right edge, de-collided
    const right = ends.filter((e) => !e.current).sort((a, b) => a.y - b.y);
    for (let k = 1; k < right.length; k++) if (right[k].y - right[k - 1].y < 13) right[k].y = right[k - 1].y + 13;
    for (const e of right) {
      svgEl("text", { x: m.l + iw + 6, y: e.y, class: "end-label", "dominant-baseline": "middle" }, g).textContent = e.s.label;
    }
    const cur = ends.find((e) => e.current);
    if (cur) {
      const t = svgEl("text", { x: cur.x, y: cur.y - 10, class: "end-label strong", "text-anchor": "middle" }, g);
      t.textContent = cur.s.label;
    }
    if (opts.median) {
      const mi = Math.min(xEnd - 1, opts.median.length - 1);
      const mv = opts.median[mi];
      if (mv != null && !right.some((e) => Math.abs(e.y - Y(mv)) < 12)) {
        svgEl("text", { x: m.l + iw + 6, y: Y(mv), class: "end-label muted", "dominant-baseline": "middle" }, g).textContent = "Median";
      }
    }

    // crosshair
    const cross = svgEl("line", { y1: m.t, y2: m.t + ih, class: "crosshair", visibility: "hidden" }, svg);
    const dots = opts.series.map((s) => svgEl("circle", { r: 3.5, class: "hover-dot", style: `--c:${s.color}`, visibility: "hidden" }, svg));
    const hit = svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" }, svg);
    let idxNow = opts.lastIdx ?? 0;
    const place = (i) => {
      i = Math.max(0, Math.min(xEnd - 1, i)); idxNow = i;
      const x = X(i);
      cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
      const rows = [];
      opts.series.forEach((s, k) => {
        const v = s.values[i];
        if (v == null) { dots[k].setAttribute("visibility", "hidden"); return; }
        dots[k].setAttribute("cx", x); dots[k].setAttribute("cy", Y(v)); dots[k].setAttribute("visibility", "visible");
        rows.push({ color: s.color, value: `${fmt(v, opts.digits ?? 1)}″`, label: s.label });
      });
      if (opts.median?.[i] != null) rows.push({ color: "var(--ink-2)", value: `${fmt(opts.median[i], opts.digits ?? 1)}″`, label: "Median" });
      if (opts.band?.p10[i] != null) rows.push({ band: true, color: "var(--band-key)", value: `${fmt(opts.band.p10[i], opts.digits ?? 1)}–${fmt(opts.band.p90[i], opts.digits ?? 1)}″`, label: "Typical range (10–90%)" });
      showTip(tip, container, x, m.t, rows, wyLabel(i));
    };
    const hide = () => { cross.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden")); tip.hidden = true; };
    hit.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      place(Math.round(((e.clientX - r.left) * (W / r.width) - m.l) / iw * xEnd));
    });
    hit.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => place(idxNow));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 7 : 1;
      if (e.key === "ArrowRight") { place(idxNow + step); e.preventDefault(); }
      if (e.key === "ArrowLeft") { place(idxNow - step); e.preventDefault(); }
    });
  });
}

export const ensoLabel = (e) => e.phase === "neutral" ? "Neutral"
  : `${e.strength[0].toUpperCase()}${e.strength.slice(1)} ${e.phase === "nino" ? "El Niño" : "La Niña"}`;

// ============================================================ year bars (value on this date, every year)
// opts: { bars:[{key,label,value,color?,current?,enso?}], ref:{value,label}, onToggle(key),
//         mode: "compare" (bars colored by comparison year) | "enso" (bars colored by El Niño / La Niña phase),
//         phaseRefs: [{phase, value, label}] (enso mode: median line per phase) }
export function yearBars(container, opts) {
  frame(container, (W, tip) => {
    const enso = opts.mode === "enso";
    const H = 170, m = { t: 12, r: 8, b: 24, l: 34 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const n = opts.bars.length;
    const refVals = enso ? (opts.phaseRefs || []).map((r) => r.value) : [opts.ref?.value ?? 0];
    const { max, ticks } = niceTicks(Math.max(1, ...opts.bars.map((b) => b.value ?? 0), ...refVals) * 1.05);
    const slot = iw / n, gap = Math.min(2, slot * 0.25), bw = Math.max(1.5, slot - gap);
    const Y = (v) => m.t + ih - (v / max) * ih;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "chart-svg", role: "group", "aria-label": opts.aria });
    container.prepend(svg);
    for (const t of ticks) {
      svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(t), y2: Y(t), class: t === 0 ? "axis" : "grid" }, svg);
      svgEl("text", { x: m.l - 6, y: Y(t), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, svg).textContent = t;
    }
    const every = Math.ceil(n / Math.max(2, Math.floor(iw / 58)));
    opts.bars.forEach((b, i) => {
      const x = m.l + i * slot + gap / 2;
      if (i % every === 0 || b.current) {
        svgEl("text", { x: x + bw / 2, y: H - 7, class: `tick${b.current ? " strong" : ""}`, "text-anchor": "middle" }, svg)
          .textContent = b.short;
      }
      if (b.value == null) return;
      const y = Y(b.value), h = Math.max(0, m.t + ih - y);
      const r = Math.min(3, bw / 2, h);
      const d = `M${x},${m.t + ih}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${m.t + ih}Z`;
      const ph = b.enso?.phase;
      const cls = enso
        ? `bar ph-${ph || "none"}${ph && ph !== "neutral" ? ` ${b.enso.strength.replace(" ", "-")}` : ""}${b.current ? " now" : ""}`
        : b.current ? "bar current" : b.color ? "bar picked" : "bar";
      svgEl("path", { d, class: cls, style: !enso && b.color ? `--c:${b.color}` : null }, svg);
      const canToggle = !enso && !b.current;
      const hitR = svgEl("rect", { x: m.l + i * slot, y: m.t, width: slot, height: ih, fill: "transparent",
        tabindex: canToggle ? 0 : -1, role: canToggle ? "button" : "img", class: "bar-hit",
        "aria-label": `${b.label}: ${fmt(b.value, 1)} inches${b.enso ? `, ${ensoLabel(b.enso)}` : ""}.${canToggle ? ` ${b.color ? "Remove from" : "Add to"} comparison` : ""}` }, svg);
      const phaseColor = ph === "nino" ? "var(--nino)" : ph === "nina" ? "var(--nina)" : ph === "neutral" ? "var(--neutral)" : "var(--bar)";
      const show = () => showTip(tip, container, x + bw / 2, m.t, [
        { color: enso ? phaseColor : b.current ? "var(--s1)" : b.color || "var(--bar)", value: `${fmt(b.value, 1)}″`, label: b.current ? "This winter" : "on this date" },
        ...(!enso && opts.ref ? [{ color: "var(--ink-2)", value: `${fmt(opts.ref.value, 1)}″`, label: opts.ref.label }] : []),
        ...(enso ? (opts.phaseRefs || []).filter((r) => r.phase === ph).map((r) => ({ color: phaseColor, value: `${fmt(r.value, 1)}″`, label: r.label })) : []),
        ...(b.enso ? [{ color: b.enso.phase === "nino" ? "var(--nino)" : b.enso.phase === "nina" ? "var(--nina)" : null,
          value: ensoLabel(b.enso), label: `ONI ${b.enso.oni > 0 ? "+" : ""}${b.enso.oni.toFixed(1)}${b.enso.partial ? ` (${b.enso.partial}, so far)` : ""}` }] : []),
      ], `${b.label}${canToggle ? (b.color ? " · tap to remove" : " · tap to compare") : ""}`);
      hitR.addEventListener("pointerenter", show);
      hitR.addEventListener("focus", show);
      hitR.addEventListener("pointerleave", () => { tip.hidden = true; });
      hitR.addEventListener("blur", () => { tip.hidden = true; });
      if (canToggle) {
        hitR.addEventListener("click", () => opts.onToggle?.(b.key));
        hitR.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); opts.onToggle?.(b.key); } });
      }
    });
    if (enso) {
      for (const r of opts.phaseRefs || []) {
        svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(r.value), y2: Y(r.value), class: `ref-line ph-${r.phase}` }, svg);
      }
    } else if (opts.ref?.value != null) {
      svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(opts.ref.value), y2: Y(opts.ref.value), class: "ref-line" }, svg);
    }
  });
}

// ============================================================ 6-hour forecast bars
// opts: { periods:[{t0,t1,v}], days:7, tzLabel }
export function forecastBars(container, opts) {
  frame(container, (W, tip) => {
    const H = 170, m = { t: 14, r: 8, b: 30, l: 30 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const start = new Date(); start.setMinutes(0, 0, 0);
    const t0 = start.getTime(), t1 = t0 + 7 * 86400e3;
    const ps = opts.periods.filter((p) => p.t0 < t1);
    const { max, ticks } = niceTicks(Math.max(2, ...ps.map((p) => p.v)) * 1.1, 3);
    const X = (t) => m.l + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * iw;
    const Y = (v) => m.t + ih - (v / max) * ih;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "chart-svg", role: "group", "aria-label": opts.aria });
    container.prepend(svg);
    for (const t of ticks) {
      svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(t), y2: Y(t), class: t === 0 ? "axis" : "grid" }, svg);
      svgEl("text", { x: m.l - 6, y: Y(t), class: "tick", "text-anchor": "end", "dominant-baseline": "middle" }, svg).textContent = t;
    }
    // day separators + labels
    const d = new Date(t0); d.setHours(24, 0, 0, 0);
    const days = [];
    for (let k = 0; k < 8; k++) { days.push(new Date(d)); d.setDate(d.getDate() + 1); }
    const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: "short" });
    let prev = t0;
    days.forEach((day) => {
      const t = day.getTime();
      if (t <= t1) svgEl("line", { x1: X(t), x2: X(t), y1: m.t, y2: m.t + ih, class: "grid day" }, svg);
      const mid = (Math.max(prev, t0) + Math.min(t, t1)) / 2;
      if (Math.min(t, t1) - Math.max(prev, t0) > 6 * 3600e3) {
        svgEl("text", { x: X(mid), y: H - 16, class: "tick", "text-anchor": "middle" }, svg)
          .textContent = new Date(prev).toDateString() === new Date().toDateString() ? "Today" : fmtDay.format(new Date(prev + 1));
        // spread each period evenly over its hours; count only the part inside this day (and not in the past)
        const lo = Math.max(prev, t0);
        const total = ps.reduce((a, p) => {
          const ov = Math.min(p.t1, t) - Math.max(p.t0, lo);
          return ov > 0 ? a + p.v * (ov / (p.t1 - p.t0)) : a;
        }, 0);
        svgEl("text", { x: X(mid), y: H - 3, class: "tick strong", "text-anchor": "middle" }, svg).textContent = total >= 0.05 ? `${fmt(total, total < 10 ? 1 : 0)}″` : "–";
      }
      prev = t;
    });
    const fmtTime = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric" });
    for (const p of ps) {
      const x0 = X(p.t0) + 1, x1 = X(p.t1) - 1, w = Math.max(1, x1 - x0);
      if (p.v > 0.04) {
        const y = Y(p.v), h = m.t + ih - y, r = Math.min(3, w / 2, h);
        svgEl("path", { d: `M${x0},${m.t + ih}V${y + r}Q${x0},${y} ${x0 + r},${y}H${x1 - r}Q${x1},${y} ${x1},${y + r}V${m.t + ih}Z`, class: "bar snow" }, svg);
      }
      const hitR = svgEl("rect", { x: X(p.t0), y: m.t, width: Math.max(4, X(p.t1) - X(p.t0)), height: ih, fill: "transparent", tabindex: 0, class: "bar-hit",
        "aria-label": `${fmtTime.format(new Date(p.t0))}: ${fmt(p.v, 1)} inches of snow` }, svg);
      const show = () => showTip(tip, container, (x0 + x1) / 2, m.t,
        [{ color: "var(--s1)", value: `${fmt(p.v, 1)}″`, label: `snow in ${Math.round((p.t1 - p.t0) / 3600e3)} hr` }],
        `${fmtTime.format(new Date(p.t0))} – ${new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(new Date(p.t1))}`);
      hitR.addEventListener("pointerenter", show); hitR.addEventListener("focus", show);
      hitR.addEventListener("pointerleave", () => { tip.hidden = true; }); hitR.addEventListener("blur", () => { tip.hidden = true; });
    }
  });
}
