# Uniride Offline Map (MBTiles) — How to Generate

Uniride renders the offline campus map from a **local raster MBTiles** file:

- `assets/mbtiles/unimaid-2.mbtiles`

The app copies this file to device storage on first run (MBTiles must be read
from the filesystem, not directly from Flutter assets).

## Target coverage (MVP)

- Area: **University of Maiduguri campus only**
- Zoom levels: **14 → 18**
- Default center (in-app): **11.8559, 13.1510**

## Option A (recommended for MVP): Mobile Atlas Creator (MOBAC)

This is the simplest way to build a small raster MBTiles file for a specific
area + zoom range.

1. Install **Mobile Atlas Creator** (MOBAC).
2. Choose a tile source (e.g., OpenStreetMap “Mapnik”) for *generation-time only*.
3. Set the atlas format to **MBTiles**.
4. Select a rectangle covering only the Unimaid campus.
5. Select zoom levels **14–18**.
6. Create the atlas and export it as `unimaid-2.mbtiles`.
7. Put the output file at `assets/mbtiles/unimaid-2.mbtiles`.

Notes:
- Keep the selected rectangle tight to avoid large file sizes.
- Generating tiles may download data from a tile provider; keep usage small and
  respectful.

## Option B: MapTiler Desktop (paid, easiest UI)

If you have access to MapTiler Desktop:

1. Create a new map / area of interest around Unimaid campus.
2. Export as **MBTiles (raster)**.
3. Use zoom levels **14–18**.
4. Save as `assets/mbtiles/unimaid-2.mbtiles`.

## App integration checklist

- `pubspec.yaml` includes `assets/mbtiles/`
- `assets/mbtiles/unimaid-2.mbtiles` exists (the repo currently ships only a README)
- Run `flutter pub get`
- Launch the app and open the Student map screen to verify:
  - map renders with **no internet**
  - markers appear for campus landmarks
