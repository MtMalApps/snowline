"""
Build data/stations.json: the SNOTEL stations the dashboard shows, grouped by
mountain area, with each station's NWS forecast grid point and forecast zone.

Run this rarely (when you add/remove stations or change groupings):
    python scripts/build_stations.py
"""
import json
import time
import urllib.request
from pathlib import Path

# ---------------------------------------------------------------- constants
AWDB = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1"
NWS = "https://api.weather.gov"
USER_AGENT = "snow-dashboard (personal, non-commercial)"
OUT = Path(__file__).resolve().parent.parent / "data" / "stations.json"

# Area -> station names (as NRCS spells them). Order here = order on the page.
# Any active MT/ID station not listed is skipped (and printed so you can add it).
AREAS = [
    ("panhandle", "Idaho Panhandle & Cabinets", "ID/MT", [
        "Hidden Lake", "Myrtle Creek", "Schweitzer Basin", "Bear Mountain", "Ragged Mountain",
        "Mosquito Ridge", "Hawkins Lake", "Garver Creek", "Banfield Mountain", "Poorman Creek",
        "Chicago Ridge", "Bassoo Peak"]),
    ("flathead", "Flathead, Glacier & Swan", "MT", [
        "Stahl Peak", "Grave Creek", "Flattop Mtn.", "Many Glacier", "Stryker Basin", "Emery Creek",
        "Hand Creek", "Noisy Basin", "Blacktail Mtn", "Moss Peak", "Bisson Creek", "Kraft Creek"]),
    ("front", "Rocky Mountain Front", "MT", [
        "Pike Creek", "Badger Pass", "Dupuyer Creek", "Waldron", "Mount Lockhart", "Wood Creek"]),
    ("stjoe", "Silver Valley, St. Joe & Clearwater", "ID", [
        "Sunset", "Humboldt Gulch", "Lookout", "Mica Creek", "Lost Lake", "Sherwin", "Moscow Mountain",
        "Elk Butte", "Hoodoo Basin", "Cool Creek", "Shanghi Summit", "Crater Meadows", "Pierce R.S.",
        "Hemlock Butte"]),
    ("missoula", "Missoula, Seeley & Blackfoot", "MT", [
        "North Fork Jocko", "Sleeping Woman", "Stuart Mountain", "Lubrecht Flume", "N Fk Elk Creek",
        "Copper Camp", "Copper Bottom", "Nevada Ridge"]),
    ("bitterroot", "Bitterroot & Lolo", "MT/ID", [
        "Lolo Pass", "Savage Pass", "Twin Lakes", "Twelvemile Creek", "Daly Creek", "Skalkaho Summit",
        "Nez Perce Camp", "Mountain Meadows", "Saddle Mtn.", "Moose Creek"]),
    ("pintler", "Pintlers, Flints & Butte", "MT", [
        "Combination", "Black Pine", "Warm Springs", "Peterson Meadows", "Barker Lakes", "Calvert Creek",
        "Basin Creek", "Rocker Peak", "Frohner Meadow", "Tizer Basin"]),
    ("central", "Central Montana Ranges", "MT", [
        "Stringer Creek", "Onion Park", "Deadman Creek", "Spur Park", "Daisy Peak", "Pickfoot Creek",
        "Boulder Mountain", "Elk Peak Alt", "Porcupine", "S Fork Shields"]),
    ("gallatin", "Bridger, Gallatin & Madison", "MT", [
        "Brackett Creek", "Sacajawea", "Lick Creek", "Shower Falls", "Lone Mountain", "Albro Lake",
        "Lower Twin", "Carrot Basin", "Beaver Creek"]),
    ("yellowstone", "West Yellowstone & Island Park", "MT/ID", [
        "West Yellowstone", "Whiskey Creek", "Madison Plateau", "Black Bear", "White Elephant",
        "Island Park", "Crab Creek", "Tepee Creek", "Lakeview Ridge", "Clover Meadow", "Short Creek",
        "Divide"]),
    ("beartooth", "Absaroka, Beartooth & Cooke City", "MT", [
        "East Boulder Mine", "Placer Basin", "Box Canyon", "Mill Creek", "Monument Peak",
        "Northeast Entrance"]),
    ("beaverhead", "Beaverhead & Pioneers", "MT", [
        "Mule Creek", "Slagamelt Lakes", "Darkhorse Lake", "Bloody Dick", "Lemhi Ridge", "JL Meadow",
        "Beagle Springs"]),
    ("mccall", "McCall & West Central Idaho", "ID", [
        "Secesh Summit", "West Branch", "Brundage Reservoir", "Bear Basin", "Long Valley", "Puhi Flat",
        "Big Creek Summit", "Bear Saddle", "Deadwood Summit", "Van Wyck", "Cozy Cove"]),
    ("salmon", "Salmon & Lemhi", "ID", [
        "Perreau Meadows", "Schwartz Lake", "Morgan Creek", "Mill Creek Summit", "Meadow Lake",
        "Moonshine", "Mahogany Creek", "Hilts Creek"]),
    ("boise", "Boise Mountains", "ID", [
        "Banner Summit", "Jackson Peak", "Graham Guard Sta.", "Mores Creek Summit", "Bogus Basin",
        "Atlanta Summit", "Trinity Mtn.", "Prairie", "Camas Creek Divide"]),
    ("sawtooth", "Sawtooth & Wood River", "ID", [
        "Galena", "Galena Summit", "Vienna Mine", "Stickney Mill", "Lost-Wood Divide", "Chocolate Gulch",
        "Hyndman", "Bear Canyon", "Smiley Mountain", "Swede Peak", "Garfield R.S.", "Dollarhide Summit",
        "Fish Ck", "Couch Summit", "Soldier R.S."]),
    ("seidaho", "Southeast Idaho", "ID", [
        "Pine Creek Pass", "Sheep Mtn.", "Somsen Ranch", "Pebble Creek", "Wildhorse Divide",
        "Slug Creek Divide", "Sedgwick Peak", "Giveout", "Emigrant Summit", "Oxford Spring",
        "Franklin Basin"]),
    ("southidaho", "South Hills & Owyhee", "ID", [
        "Howell Canyon", "Magic Mountain", "Bostetter R.S.", "Wilson Creek", "Reynolds Creek",
        "South Mtn.", "Mud Flat"]),
]


def get_json(url, headers=None, tries=4):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # NWS throws occasional 500s
            if attempt == tries - 1:
                raise
            print(f"  retry {attempt + 1} for {url}: {e}")
            time.sleep(2 + attempt * 2)


def main():
    print("Fetching NRCS station metadata ...")
    meta = get_json(f"{AWDB}/stations?stationTriplets=*:MT:SNTL,*:ID:SNTL&returnForecastPointMetadata=false")
    active = {m["name"]: m for m in meta
              if m["networkCode"] == "SNTL" and m["endDate"].startswith("2100")}

    used, stations, areas = set(), [], []
    for area_id, area_name, states, names in AREAS:
        areas.append({"id": area_id, "name": area_name, "states": states})
        for name in names:
            m = active.get(name)
            if not m:
                print(f"  !! not found / inactive: {name}")
                continue
            used.add(name)
            print(f"  {area_id:11} {name}")
            pt = get_json(f"{NWS}/points/{m['latitude']:.4f},{m['longitude']:.4f}")["properties"]
            stations.append({
                "id": m["stationTriplet"],
                "name": name.replace("Mtn.", "Mtn").replace("R.S.", "RS").replace("Sta.", "Station"),
                "area": area_id,
                "state": m["stateCode"],
                "elev": round(m["elevation"]),
                "lat": round(m["latitude"], 5),
                "lon": round(m["longitude"], 5),
                "begin": m["beginDate"][:10],
                "wfo": pt["gridId"], "gx": pt["gridX"], "gy": pt["gridY"],
                "zone": pt["forecastZone"].rsplit("/", 1)[-1],
            })
            time.sleep(0.15)

    skipped = sorted(n for n, m in active.items() if n not in used and
                     (m["stateCode"] == "ID" or m["longitude"] < -110.0))
    if skipped:
        print("Not assigned to an area (add to AREAS if wanted):", ", ".join(skipped))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"areas": areas, "stations": stations}, indent=1), encoding="utf-8")
    print(f"Wrote {len(stations)} stations to {OUT}")


if __name__ == "__main__":
    main()
