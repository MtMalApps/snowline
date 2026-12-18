"""Build data/places.json: valley towns, mountain passes and ski areas for each mountain area.

Towns get the nearby NWS / co-op weather observer with the longest snowfall record (from NOAA's
ACIS), so we can show snow on the ground and season snowfall vs. normal. Every place gets its NWS
forecast grid cell and forecast zone (for alerts).

Run once (or when the list changes):  python scripts/build_places.py
"""
import json
import math
import time
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ACIS = "https://data.rcc-acis.org"
NWS = "https://api.weather.gov"
USER_AGENT = "snow-dashboard (personal, non-commercial)"
OUT = Path(__file__).resolve().parent.parent / "data" / "places.json"

SEARCH_DEG = 0.22            # look for an observer within this many degrees of the town
MAX_KM = 20                  # ...and no farther than this
MIN_RECORD_YEARS = 15        # enough years for a normal; shorter records are a fallback (no normal)
RECENT_DAYS = 6              # observer must have reported this recently (co-op data can lag)

# (area id, kind, name, lat, lon, elevation ft or None).  kind: town | pass | ski
# Elevation is given for passes (the signed summit); towns use the observer's elevation and
# ski areas show the NWS grid-cell elevation.
PLACES = [
    ("panhandle", "town", "Sandpoint", 48.276, -116.553, None),
    ("panhandle", "town", "Bonners Ferry", 48.691, -116.316, None),
    ("panhandle", "town", "Libby", 48.388, -115.556, None),
    ("panhandle", "ski", "Schweitzer", 48.368, -116.623, None),
    ("flathead", "town", "Kalispell", 48.196, -114.313, None),
    ("flathead", "town", "Whitefish", 48.411, -114.338, None),
    ("flathead", "town", "West Glacier", 48.500, -113.985, None),
    ("flathead", "town", "Polson", 47.693, -114.163, None),
    ("flathead", "pass", "Marias Pass", 48.318, -113.352, 5213),
    ("flathead", "ski", "Whitefish Mountain", 48.483, -114.355, None),
    ("front", "town", "Browning", 48.556, -113.013, None),
    ("front", "town", "Choteau", 47.812, -112.184, None),
    ("front", "town", "Augusta", 47.492, -112.393, None),
    ("front", "pass", "Rogers Pass", 47.076, -112.372, 5610),
    ("stjoe", "town", "Coeur d'Alene", 47.678, -116.780, None),
    ("stjoe", "town", "Kellogg", 47.538, -116.136, None),
    ("stjoe", "town", "Wallace", 47.474, -115.927, None),
    ("stjoe", "town", "St. Maries", 47.314, -116.563, None),
    ("stjoe", "town", "Orofino", 46.479, -116.255, None),
    ("stjoe", "town", "Moscow", 46.732, -117.000, None),
    ("stjoe", "pass", "Lookout Pass", 47.457, -115.697, 4710),
    ("stjoe", "ski", "Silver Mountain", 47.495, -116.115, None),
    ("missoula", "town", "Missoula", 46.872, -113.994, None),
    ("missoula", "town", "Seeley Lake", 47.180, -113.484, None),
    ("missoula", "town", "Lincoln", 46.955, -112.681, None),
    ("missoula", "town", "Superior", 47.192, -114.892, None),
    ("missoula", "ski", "Montana Snowbowl", 47.014, -114.004, None),
    ("bitterroot", "town", "Hamilton", 46.247, -114.160, None),
    ("bitterroot", "town", "Stevensville", 46.510, -114.093, None),
    ("bitterroot", "town", "Darby", 46.021, -114.178, None),
    ("bitterroot", "pass", "Lolo Pass", 46.635, -114.580, 5233),
    ("bitterroot", "pass", "Lost Trail Pass", 45.693, -113.938, 7014),
    ("pintler", "town", "Butte", 46.004, -112.535, None),
    ("pintler", "town", "Anaconda", 46.128, -112.947, None),
    ("pintler", "town", "Philipsburg", 46.332, -113.294, None),
    ("pintler", "town", "Deer Lodge", 46.398, -112.731, None),
    ("pintler", "pass", "Homestake Pass", 45.921, -112.403, 6329),
    ("pintler", "ski", "Discovery", 46.249, -113.244, None),
    ("central", "town", "Helena", 46.596, -112.027, None),
    ("central", "town", "White Sulphur Springs", 46.548, -110.902, None),
    ("central", "town", "Townsend", 46.319, -111.520, None),
    ("central", "pass", "MacDonald Pass", 46.560, -112.310, 6320),
    ("central", "ski", "Great Divide", 46.751, -112.312, None),
    ("central", "ski", "Showdown", 46.840, -110.700, None),
    ("gallatin", "town", "Bozeman", 45.680, -111.038, None),
    ("gallatin", "town", "Big Sky", 45.262, -111.306, None),
    ("gallatin", "town", "Ennis", 45.349, -111.729, None),
    ("gallatin", "pass", "Bozeman Pass", 45.661, -110.802, 5702),
    ("gallatin", "ski", "Bridger Bowl", 45.817, -110.897, None),
    ("gallatin", "ski", "Big Sky Resort", 45.285, -111.401, None),
    ("yellowstone", "town", "West Yellowstone", 44.662, -111.104, None),
    ("yellowstone", "town", "Island Park", 44.420, -111.370, None),
    ("yellowstone", "town", "Ashton", 44.072, -111.448, None),
    ("yellowstone", "pass", "Targhee Pass", 44.680, -111.272, 7072),
    ("beartooth", "town", "Livingston", 45.662, -110.561, None),
    ("beartooth", "town", "Gardiner", 45.032, -110.706, None),
    ("beartooth", "town", "Cooke City", 45.020, -109.934, None),
    ("beartooth", "town", "Red Lodge", 45.185, -109.247, None),
    ("beartooth", "ski", "Red Lodge Mountain", 45.190, -109.336, None),
    ("beaverhead", "town", "Dillon", 45.216, -112.638, None),
    ("beaverhead", "town", "Wisdom", 45.618, -113.450, None),
    ("beaverhead", "town", "Jackson", 45.368, -113.409, None),
    ("beaverhead", "pass", "Monida Pass", 44.561, -112.306, 6870),
    ("mccall", "town", "McCall", 44.911, -116.099, None),
    ("mccall", "town", "Cascade", 44.516, -116.042, None),
    ("mccall", "town", "Council", 44.730, -116.438, None),
    ("mccall", "town", "Grangeville", 45.927, -116.122, None),
    ("mccall", "ski", "Brundage", 45.005, -116.155, None),
    ("mccall", "ski", "Tamarack", 44.671, -116.123, None),
    ("salmon", "town", "Salmon", 45.176, -113.895, None),
    ("salmon", "town", "Challis", 44.505, -114.232, None),
    ("salmon", "town", "Leadore", 44.681, -113.361, None),
    ("boise", "town", "Boise", 43.615, -116.202, None),
    ("boise", "town", "Idaho City", 43.829, -115.834, None),
    ("boise", "town", "Lowman", 44.081, -115.620, None),
    ("boise", "pass", "Banner Summit", 44.357, -115.232, 7056),
    ("boise", "ski", "Bogus Basin", 43.766, -116.102, None),
    ("sawtooth", "town", "Ketchum", 43.681, -114.364, None),
    ("sawtooth", "town", "Hailey", 43.520, -114.315, None),
    ("sawtooth", "town", "Stanley", 44.216, -114.938, None),
    ("sawtooth", "town", "Fairfield", 43.346, -114.792, None),
    ("sawtooth", "pass", "Galena Summit", 43.873, -114.713, 8701),
    ("sawtooth", "ski", "Sun Valley (Bald Mtn)", 43.660, -114.403, None),
    ("seidaho", "town", "Pocatello", 42.871, -112.445, None),
    ("seidaho", "town", "Idaho Falls", 43.492, -112.034, None),
    ("seidaho", "town", "Driggs", 43.723, -111.111, None),
    ("seidaho", "town", "Montpelier", 42.322, -111.298, None),
    ("seidaho", "pass", "Pine Creek Pass", 43.570, -111.212, 6764),
    ("seidaho", "ski", "Pebble Creek", 42.790, -112.110, None),
    ("southidaho", "town", "Twin Falls", 42.563, -114.461, None),
    ("southidaho", "town", "Burley", 42.536, -113.793, None),
    ("southidaho", "ski", "Pomerelle", 42.318, -113.606, None),
]


def get_json(url, body=None, tries=4):
    data = None if body is None else json.dumps(body).encode()
    headers = {"User-Agent": USER_AGENT, "Accept": "application/geo+json, application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=headers)
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"  retry {url}: {e}")
            time.sleep(2 + i * 3)


def slug(name):
    return "".join(c if c.isalnum() else "-" for c in name.lower()).strip("-").replace("--", "-")


def km(lat1, lon1, lat2, lon2):
    dx = (lon2 - lon1) * 111.32 * math.cos(math.radians((lat1 + lat2) / 2))
    dy = (lat2 - lat1) * 110.57
    return math.hypot(dx, dy)


def find_observer(lat, lon):
    """Nearby station with the longest snowfall record that is still reporting."""
    today = date.today()
    recent = (today - timedelta(days=RECENT_DAYS)).isoformat()
    search_from = (today - timedelta(days=45)).isoformat()
    bbox = f"{lon - SEARCH_DEG:.3f},{lat - SEARCH_DEG * 0.75:.3f},{lon + SEARCH_DEG:.3f},{lat + SEARCH_DEG * 0.75:.3f}"
    res = get_json(f"{ACIS}/StnMeta", {"bbox": bbox, "elems": "snow", "sdate": search_from, "edate": today.isoformat(),
                                        "meta": "name,uid,ll,elev,valid_daterange,sids"})
    best = None
    for m in res.get("meta", []):
        rng = (m.get("valid_daterange") or [[]])[0]
        if len(rng) < 2 or rng[1] < recent or not m.get("ll"):
            continue
        years = (date.fromisoformat(rng[1]) - date.fromisoformat(rng[0])).days / 365.25
        d = km(lat, lon, m["ll"][1], m["ll"][0])
        if d > MAX_KM:
            continue
        # a long record wins (it gives a normal); among those, closer is better
        score = (1000 if years >= MIN_RECORD_YEARS else 0) + min(years, 60) - d * 1.5
        if not best or score > best[0]:
            best = (score, m, d, years)
    if not best:
        return None
    _, m, d, years = best
    return {"uid": m["uid"], "name": m["name"].title(), "elev": round(m.get("elev") or 0),
            "lat": round(m["ll"][1], 4), "lon": round(m["ll"][0], 4), "km": round(d, 1), "since": int(date.today().year - years)}


def main():
    places = []
    for area, kind, name, lat, lon, elev in PLACES:
        pt = get_json(f"{NWS}/points/{lat:.4f},{lon:.4f}")["properties"]
        rel = pt.get("relativeLocation", {}).get("properties", {})
        p = {"id": f"{kind}-{slug(name)}", "name": name, "kind": kind, "area": area,
             "lat": lat, "lon": lon, "elev": elev, "state": rel.get("state"),
             "wfo": pt["gridId"], "gx": pt["gridX"], "gy": pt["gridY"],
             "zone": pt["forecastZone"].rsplit("/", 1)[-1]}
        note = f"NWS says near {rel.get('city')}, {rel.get('state')}"
        if kind == "town":
            obs = find_observer(lat, lon)
            if obs:
                p["obs"] = obs
                p["elev"] = obs["elev"]
                note += f" | observer {obs['name']} ({obs['km']} km, since {obs['since']})"
            else:
                note += " | NO OBSERVER"
        print(f"  {area:11} {kind:4} {name:24} {note}")
        places.append(p)
        time.sleep(0.15)
    OUT.write_text(json.dumps({"places": places}, indent=1), encoding="utf-8")
    print(f"Wrote {len(places)} places ({sum('obs' in p for p in places)} with snow observers) to {OUT}")


if __name__ == "__main__":
    main()
