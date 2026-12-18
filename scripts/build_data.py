"""
Build data/current.json: everything the overview screen needs in one small file.
  - SNOTEL: latest snow water equivalent (SWE), median for the date, snow depth, recent changes
  - NWS:    7-day snowfall / temperature / snow level / wind per station grid point
  - Avalanche.org: danger rating for the forecast zone each station sits in
  - NWS:    active winter-related alerts for MT and ID

Run hourly (GitHub Action) or by hand:
    python scripts/build_data.py
Standard library only - no pip installs needed.
"""
import json
import re
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

# ---------------------------------------------------------------- constants
AWDB = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1"
NWS = "https://api.weather.gov"
AVY_MAP = "https://api.avalanche.org/v2/public/products/map-layer"
ONI_URL = "https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt"   # NOAA Oceanic Nino Index
USER_AGENT = "snow-dashboard (personal, non-commercial)"
ROOT = Path(__file__).resolve().parent.parent
STATIONS = ROOT / "data" / "stations.json"
OUT = ROOT / "data" / "current.json"

SNOTEL_CHUNK = 20          # stations per AWDB request (big requests get slow)
SNOTEL_DAYS_BACK = 10
FORECAST_DAYS = 7
WORKERS = 6
PACIFIC_WFOS = {"OTX", "PDT", "SEW"}   # everything else here is Mountain time
ALERT_WORDS = ("Winter", "Blizzard", "Avalanche", "Snow", "Ice Storm", "Wind Chill",
               "Cold", "High Wind", "Freezing")

WFO_NAMES = {"MSO": "Missoula", "OTX": "Spokane", "BOI": "Boise", "PIH": "Pocatello",
             "TFX": "Great Falls", "BYZ": "Billings", "RIW": "Riverton"}
ZONE_SIMPLIFY_DEG = 0.01
AVY_BBOX = (-117.6, 41.9, -109.5, 49.1)   # lon/lat box for western MT + ID (+ edges of WY)   # drop avalanche-zone outline points closer than this (~1 km)

MM_PER_IN = 25.4
FT_PER_M = 3.28084
MPH_PER_KMH = 0.621371


# ---------------------------------------------------------------- helpers
def get_json(url, tries=4):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT,
                                                       "Accept": "application/geo+json, application/json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.load(r)
        except Exception as e:
            if attempt == tries - 1:
                print(f"  FAILED {url}: {e}")
                return None
            time.sleep(2 + attempt * 3)


def us_utc_offset(dt_utc, std_offset):
    """UTC offset (hours) for a US zone with DST. Avoids needing tzdata on Windows."""
    y = dt_utc.year
    mar1 = datetime(y, 3, 1, tzinfo=timezone.utc)
    nov1 = datetime(y, 11, 1, tzinfo=timezone.utc)
    dst_start = mar1 + timedelta(days=(6 - mar1.weekday()) % 7 + 7, hours=2 - std_offset)
    dst_end = nov1 + timedelta(days=(6 - nov1.weekday()) % 7, hours=2 - (std_offset + 1))
    return std_offset + 1 if dst_start <= dt_utc < dst_end else std_offset


DUR_RE = re.compile(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?")


def parse_valid_time(vt):
    start_s, dur_s = vt.split("/")
    start = datetime.fromisoformat(start_s)
    d, h, m = (int(x or 0) for x in DUR_RE.fullmatch(dur_s).groups())
    return start, timedelta(days=d, hours=h, minutes=m)


def hourly(layer):
    """Expand an NWS grid layer into {utc_hour: value} (value is repeated across its period)."""
    out = {}
    for v in (layer or {}).get("values", []):
        if v["value"] is None:
            continue
        start, dur = parse_valid_time(v["validTime"])
        n = max(1, int(dur.total_seconds() // 3600))
        for i in range(n):
            out[start + timedelta(hours=i)] = (v["value"], n)
    return out


def r1(x):
    return None if x is None else round(x, 1)


# ---------------------------------------------------------------- SNOTEL
def fetch_snotel(stations):
    end = date.today()
    begin = end - timedelta(days=SNOTEL_DAYS_BACK)
    ids = [s["id"] for s in stations]
    chunks = [ids[i:i + SNOTEL_CHUNK] for i in range(0, len(ids), SNOTEL_CHUNK)]

    def one(chunk):
        url = (f"{AWDB}/data?stationTriplets={','.join(chunk)}&elements=WTEQ,SNWD&duration=DAILY"
               f"&beginDate={begin}&endDate={end}&centralTendencyType=MEDIAN")
        return get_json(url) or []

    out = {}
    with ThreadPoolExecutor(WORKERS) as ex:
        for result in ex.map(one, chunks):
            for st in result:
                rec = {}
                for el in st.get("data", []):
                    code = el["stationElement"]["elementCode"]
                    vals = [v for v in el.get("values", []) if v.get("value") is not None]
                    rec[code] = vals
                out[st["stationTriplet"]] = summarize_snotel(rec)
    return out


def summarize_snotel(rec):
    swe = rec.get("WTEQ", [])
    snwd = rec.get("SNWD", [])
    s = {}
    if swe:
        last = swe[-1]
        s["date"] = last["date"]
        s["swe"] = last["value"]
        s["sweMed"] = last.get("median")
        week = [v for v in swe if v["date"] <= (date.fromisoformat(last["date"]) - timedelta(days=7)).isoformat()]
        s["swe7"] = r1(last["value"] - week[-1]["value"]) if week else None
    if snwd:
        by_date = {v["date"]: v["value"] for v in snwd}
        last = snwd[-1]
        d0 = date.fromisoformat(last["date"])
        s["depth"] = last["value"]
        s["depthDate"] = last["date"]
        # Change in depth over 1 and 3 days. Settling makes these "net", not true new snow.
        for n, key in ((1, "d24"), (3, "d72")):
            prev = by_date.get((d0 - timedelta(days=n)).isoformat())
            s[key] = None if prev is None else last["value"] - prev
        s["depthSeries"] = [by_date.get((d0 - timedelta(days=i)).isoformat()) for i in range(7, -1, -1)]
    return s


# ---------------------------------------------------------------- NWS forecast
def fetch_forecasts(stations):
    grids = sorted({f"{s['wfo']}/{s['gx']},{s['gy']}" for s in stations})

    def one(g):
        data = get_json(f"{NWS}/gridpoints/{g}")
        time.sleep(0.1)
        return g, (summarize_grid(data["properties"], g.split("/")[0]) if data else None)

    with ThreadPoolExecutor(WORKERS) as ex:
        return {g: f for g, f in ex.map(one, grids) if f}


def summarize_grid(p, wfo):
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    std = -8 if wfo in PACIFIC_WFOS else -7
    off = us_utc_offset(now, std)
    local_today = (now + timedelta(hours=off)).date()

    snow = hourly(p.get("snowfallAmount"))          # mm over the period -> spread per hour
    temp = hourly(p.get("temperature"))             # C
    lvl = hourly(p.get("snowLevel"))                # m
    gust = hourly(p.get("windGust"))                # km/h
    pop = hourly(p.get("probabilityOfPrecipitation"))

    days = []
    for i in range(FORECAST_DAYS):
        d = local_today + timedelta(days=i)
        # local midnight -> UTC
        start = datetime(d.year, d.month, d.day, tzinfo=timezone.utc) - timedelta(hours=off)
        hrs = [start + timedelta(hours=h) for h in range(24)]
        sn = sum(snow[h][0] / snow[h][1] for h in hrs if h in snow and h >= now)
        ts = [temp[h][0] for h in hrs if h in temp]
        ls = [lvl[h][0] for h in hrs if h in lvl]
        gs = [gust[h][0] for h in hrs if h in gust]
        ps = [pop[h][0] for h in hrs if h in pop]
        days.append({
            "date": d.isoformat(),
            "snow": r1(sn / MM_PER_IN) if any(h in snow for h in hrs) else None,
            "hi": None if not ts else round(max(ts) * 9 / 5 + 32),
            "lo": None if not ts else round(min(ts) * 9 / 5 + 32),
            "lvl": None if not ls else int(round(min(ls) * FT_PER_M, -2)),
            "gust": None if not gs else round(max(gs) * MPH_PER_KMH),
            "pop": None if not ps else round(max(ps)),
        })

    def next_hours(n):
        hrs = [now + timedelta(hours=h) for h in range(n)]
        if not any(h in snow for h in hrs):
            return None
        return r1(sum(snow[h][0] / snow[h][1] for h in hrs if h in snow) / MM_PER_IN)

    return {"s24": next_hours(24), "s72": next_hours(72), "s7": next_hours(24 * 7),
            "elevFt": round((p.get("elevation") or {}).get("value", 0) * FT_PER_M),
            "updated": p.get("updateTime"), "days": days}


# ---------------------------------------------------------------- avalanche
def point_in_ring(x, y, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-15) + xi:
            inside = not inside
        j = i
    return inside


def point_in_geom(x, y, geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    for poly in polys:
        if point_in_ring(x, y, poly[0]) and not any(point_in_ring(x, y, h) for h in poly[1:]):
            return True
    return False


def simplify_geom(geom):
    """Round to 3 decimals and thin points, so outlines stay small in current.json."""
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    out = []
    for poly in polys:
        ring = poly[0]
        kept = [ring[0]]
        for x, y in ring[1:]:
            if abs(x - kept[-1][0]) + abs(y - kept[-1][1]) >= ZONE_SIMPLIFY_DEG:
                kept.append([x, y])
        if len(kept) >= 4:
            out.append([[round(x, 3), round(y, 3)] for x, y in kept])
    return out      # list of outer rings, [lon, lat]


def fetch_avalanche(stations):
    """All forecast zones inside the region box (with outlines), plus which zone each station sits in."""
    data = get_json(AVY_MAP)
    if not data:
        return [], {}
    lo_x, lo_y, hi_x, hi_y = AVY_BBOX
    zones, station_zone = [], {}
    for f in data["features"]:
        g = f.get("geometry")
        if not g:
            continue
        rings = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        xs = [x for poly in rings for x, _ in poly[0]]
        ys = [y for poly in rings for _, y in poly[0]]
        if max(xs) < lo_x or min(xs) > hi_x or max(ys) < lo_y or min(ys) > hi_y:
            continue
        p = f["properties"]
        zones.append({
            "id": f["id"], "name": p["name"], "center": p["center"], "centerId": p["center_id"],
            "danger": p["danger"], "level": p["danger_level"], "color": p["color"],
            "link": p["link"], "advice": p.get("travel_advice"), "offSeason": p.get("off_season"),
            "warning": (p.get("warning") or {}).get("product"),
            "start": p.get("start_date"), "end": p.get("end_date"),
            "geom": simplify_geom(g),
        })
        for s in stations:
            if s["id"] not in station_zone and point_in_geom(s["lon"], s["lat"], g):
                station_zone[s["id"]] = f["id"]
    return zones, station_zone


# ---------------------------------------------------------------- alerts
def fetch_alerts(stations):
    zones = {s["zone"] for s in stations}
    data = get_json(f"{NWS}/alerts/active?area=MT,ID,WY") or {"features": []}
    out = []
    for f in data["features"]:
        p = f["properties"]
        if not any(w in p["event"] for w in ALERT_WORDS):
            continue
        ugc = [z for z in p.get("geocode", {}).get("UGC", []) if z in zones]
        if not ugc:
            continue
        out.append({"id": p["id"], "event": p["event"], "headline": p.get("headline"),
                    "severity": p.get("severity"), "onset": p.get("onset"), "ends": p.get("ends") or p.get("expires"),
                    "area": p.get("areaDesc"), "zones": ugc, "sender": p.get("senderName"),
                    "description": p.get("description"), "instruction": p.get("instruction")})
    return out


# ---------------------------------------------------------------- forecast discussions
KEY_HEAD_RE = re.compile(r"(?:\.KEY MESSAGES\.\.\.|KEY MESSAGES:)")
DISC_RE = re.compile(r"\.(?:DISCUSSION|SYNOPSIS|SHORT TERM)[^.]*?\.\.\.\s*(.*?)(?:\n\s*\n|&&)", re.S)


def clean(t):
    return re.sub(r"\s+", " ", t).strip()


def parse_bullets(text):
    """Read '- bullet' lines (with indented continuations) until the first plain paragraph."""
    bullets = []
    for line in text.splitlines():
        if line.strip() in ("", ):
            continue
        if line.strip() == "&&":
            break
        if line.lstrip().startswith("- "):
            bullets.append(line.lstrip()[2:])
        elif line.startswith(" ") and bullets:
            bullets[-1] += " " + line.strip()
        else:
            break
    return [clean(b) for b in bullets if clean(b)]


def fetch_discussion(wfo):
    lst = get_json(f"{NWS}/products/types/AFD/locations/{wfo}")
    if not lst or not lst.get("@graph"):
        return None
    prod = get_json(f"{NWS}/products/{lst['@graph'][0]['id']}")
    if not prod:
        return None
    text = prod["productText"]
    m = KEY_HEAD_RE.search(text)
    bullets = parse_bullets(text[m.end():]) if m else []
    summary = None
    if not bullets:
        d = DISC_RE.search(text)
        if d:
            summary = clean(d.group(1))
            if len(summary) > 700:
                summary = summary[:700].rsplit(". ", 1)[0] + "."
    return {"wfo": wfo, "office": WFO_NAMES.get(wfo, wfo), "issued": prod.get("issuanceTime"),
            "bullets": bullets[:5], "summary": summary}


def fetch_discussions(stations):
    counts = {}
    for s in stations:
        counts[s["wfo"]] = counts.get(s["wfo"], 0) + 1
    order = sorted(counts, key=lambda w: -counts[w])
    with ThreadPoolExecutor(WORKERS) as ex:
        res = list(ex.map(fetch_discussion, order))
    return [r for r in res if r]


# ---------------------------------------------------------------- El Nino / La Nina
def enso_strength(v):
    a = abs(v)
    return "very strong" if a >= 2.0 else "strong" if a >= 1.5 else "moderate" if a >= 1.0 else "weak"


def fetch_enso():
    """Winter phase from NOAA's ONI: DJF value >= +0.5 El Nino, <= -0.5 La Nina.
    Keyed by water year (DJF of Jan 2026 -> winter 2025-26 -> 2026). The current winter uses
    the latest 3-month value until DJF is published."""
    try:
        req = urllib.request.Request(ONI_URL, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=60) as r:
            text = r.read().decode("utf-8", "replace")
    except Exception as e:
        print(f"  FAILED {ONI_URL}: {e}")
        return {}
    rows = []
    for line in text.splitlines()[1:]:
        parts = line.split()
        if len(parts) == 4:
            rows.append((parts[0], int(parts[1]), float(parts[3])))
    out = {}
    for seas, yr, anom in rows:
        if seas == "DJF":
            out[yr] = anom
    res = {}
    for wy, v in out.items():
        phase = "nino" if v >= 0.5 else "nina" if v <= -0.5 else "neutral"
        res[str(wy)] = {"oni": v, "phase": phase, "strength": enso_strength(v) if phase != "neutral" else None}
    today = date.today()
    cur_wy = today.year + 1 if today.month >= 10 else today.year
    if str(cur_wy) not in res and rows:
        seas, yr, v = rows[-1]
        phase = "nino" if v >= 0.5 else "nina" if v <= -0.5 else "neutral"
        res[str(cur_wy)] = {"oni": v, "phase": phase, "strength": enso_strength(v) if phase != "neutral" else None,
                            "partial": f"{seas} {yr}"}
    return res


# ---------------------------------------------------------------- main
def main():
    t0 = time.time()
    cfg = json.loads(STATIONS.read_text(encoding="utf-8"))
    stations = cfg["stations"]

    with ThreadPoolExecutor(6) as ex:
        f_snotel = ex.submit(fetch_snotel, stations)
        f_fc = ex.submit(fetch_forecasts, stations)
        f_avy = ex.submit(fetch_avalanche, stations)
        f_alerts = ex.submit(fetch_alerts, stations)
        f_disc = ex.submit(fetch_discussions, stations)
        f_enso = ex.submit(fetch_enso)
        snotel, forecasts, (zones, station_zone), alerts, discussions = (
            f_snotel.result(), f_fc.result(), f_avy.result(), f_alerts.result(), f_disc.result())

    out = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "snotel": snotel,
        "forecast": forecasts,
        "avyZones": zones,
        "avyByStation": station_zone,
        "alerts": alerts,
        "discussions": discussions,
        "enso": f_enso.result(),
    }
    print(f"enso winters {len(out['enso'])}")
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"snotel {len(snotel)}  grids {len(forecasts)}  avy zones {len(zones)}  alerts {len(alerts)}"
          f"  discussions {len(discussions)}  -> {OUT.name} {OUT.stat().st_size // 1024} KB in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
