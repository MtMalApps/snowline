# Snowline

Snowpack, snowfall forecasts and avalanche danger for western Montana and Idaho, on one page.
It's a static web app with no server or build step, and it can be installed on a phone's home screen.

## What's in it

- **Overview**: 177 SNOTEL stations in 18 mountain areas. Each card shows snow depth, recent change,
  snow water equivalent (SWE) and % of median, 7-day forecast snowfall, avalanche danger and NWS alerts.
  You can switch between cards, a sortable table and a map, and star stations as favorites.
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
data/current.json                  overview data, rebuilt hourly (scripts/build_data.py)
.github/workflows/update-data.yml  hourly rebuild on GitHub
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

## Host it (free)

1. Push this folder to a GitHub repository.
2. In the repository settings, enable **Pages** (deploy from the `main` branch, root folder).
3. The **Update snow data** action then rebuilds `data/current.json` every hour.
   Use **Actions → Update snow data → Run workflow** to refresh it by hand.
