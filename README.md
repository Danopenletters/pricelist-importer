# Pricelist Importer for CoreBridge

Static web app (one `index.html`, no build step). Supplier pricelists are uploaded, centres pick materials, review prices
in the CoreBridge material import template layout, and download the filled template as an Excel file.

## Run locally
    python3 -m http.server 8000     # then open http://localhost:8000

## Files
- `index.html` – the whole app (HTML, CSS, JS).
- `metamark.json`, `spandex.json` – network-wide supplier lists, loaded on first visit.
- `papergraphics.json`, `premier.json` – Dartford-only lists, loaded on first visit (see `seedDartford` in index.html).
- `material_import_template.b64.txt` – the CoreBridge import template (base64) that the Excel export fills in.
- `reference/material_import_template.xlsx` – the original template.
- `tools/` – PDF parsers used to create the Spandex, Papergraphics and Premier JSON (need `pdftotext -layout` output and pdfplumber for Spandex).

## Notes
- Data is stored in each browser's localStorage (key `pricelist-importer-v1`). A shared backend is the next step for real multi-centre use.
- Libraries load from cdnjs (SheetJS, JSZip) and fonts from Google Fonts.
- Excel export writes inline strings into `xl/worksheets/sheet2.xml` of the template, preserving its dropdowns and protection.

## Deploy
Any static host: Cloudflare Pages, Netlify, Vercel or GitHub Pages. Build command: none. Publish directory: repo root.
