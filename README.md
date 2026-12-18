# Snowline

Snowpack, snowfall forecasts and avalanche danger for western Montana and Idaho, on one page.
It's a static web app with no server or build step, and it can be installed on a phone's home screen.

## What's in it

- **Overview**: a written briefing for both the mountains and the valleys (headline, valley snow and
  snow level, avalanche and alert summary, NWS forecasters' key messages) beside a map. The map opens on
  NOAA's modeled snow depth (snow cover everywhere, valleys included) and can switch to forecast snow,
  season vs. normal, or avalanche danger. Towns, passes & ski areas, and SNOTEL sites are separate layers.
  The area table expands to every place in an area; all SNOTEL stations are also in a sortable table.
- **Place pages** (63 towns, 29 passes and ski areas): forecast and avalanche rating everywhere. Towns
  with a nearby NWS / co-op observer also get snow on the ground, season snowfall vs. the 1991–2020
  normal, the season curve and "this date, every year" with El Niño / La Niña. Passes and ski areas
  show NOAA modeled depth and the nearest SNOTEL sites.
- **Station page**: current numbers, rank for the date, median peak, pace versus median, the 6-hour NWS
  snowfall forecast plus a daily table, the avalanche rating, the season curve with median, the typical
  range and up to 4 comparison winters, and "this date, every year" bars.

## Data sources (all free, no API keys)

| What | Source |
|---|---|
| SNOTEL history, medians (1991–2020) | NRCS AWDB REST API |
| Forecast grids, alerts | api.weather.gov |
| Avalanche danger by zone | api.avalanche.org (map-layer) |
| Map tiles | Esri World Topo (via Leaflet) |

## Files

```
index.html, css/app.css, js/*.js   the app
sw.js, manifest.webmanifest        offline support and install
data/stations.json                 station list and groupings (scripts/build_stations.py)
data/current.json                  overview data, built hourly by the action (not committed)
.github/workflows/update-data.yml  hourly build + deploy to GitHub Pages
```

## Run locally

```powershell
python scripts/build_data.py
python -m http.server 8765
```

Then open http://localhost:8765.

## Change stations or areas

Edit `AREAS` at the top of `scripts/build_stations.py`, then run it. It looks up each station's NWS grid point
and prints any MT/ID stations that aren't assigned to an area.

## Hosting (GitHub Pages)

Live at https://mtmalapps.github.io/snowline/

The **Build and deploy** action (`.github/workflows/update-data.yml`) runs every hour, on every push to `main`,
and on demand (**Actions → Build and deploy → Run workflow**). It builds `data/current.json` and publishes the site.
The data file is not committed (it's in `.gitignore`), so the repository only holds code changes.
For local testing, run `python scripts/build_data.py` to make your own copy.
