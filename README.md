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
- With `config.js` empty the app runs in **local mode**: data lives in the browser's localStorage (key `pricelist-importer-v1`), no login.
- With Supabase configured it runs in **shared mode**: email + password login, one shared database (see below).
- Libraries load from cdnjs (SheetJS, JSZip) and fonts from Google Fonts.
- Excel export writes inline strings into `xl/worksheets/sheet2.xml` of the template, preserving its dropdowns and protection.

## Shared database and logins (Supabase)
1. Create a free project at supabase.com.
2. SQL Editor > New query: paste `supabase/schema.sql` and Run. This creates the tables and the access rules.
3. Project Settings > API: copy the **Project URL** and the **anon / public** key into `config.js`. Never use the `service_role` key.
4. Authentication > Providers > Email: for a quick start, turn off "Confirm email" (or keep it on and people confirm by email).
5. Deploy, open the site and **create an account first yourself: the first account becomes the network admin.**
6. As admin: Pricelists > Load starter pricelists (Metamark, Spandex, Dartford's lists), then use the **Users** tab to assign each person to a centre.

Snapshots (reverting a selection) need one extra table. If your database was set up before this feature, run `supabase/snapshots.sql` once in the SQL Editor. Until then snapshots live in the browser only.

Price updates: upload a newer file for a supplier that already has a list and the app shows each cost change for approval, saving a snapshot first.

Roles: **Network admin** edits the network guide markups and network pricelists and sees every centre. **Centre user** sees the network pricelists plus
only their own centre's lists, selections and markup overrides. These limits are enforced by Postgres row level security in `schema.sql`, not just by the UI.
Copying a list from another centre is an admin action; to give every centre a list, share it with the network.

## Deploy
Any static host: Cloudflare Pages, Netlify, Vercel or GitHub Pages. Build command: none. Publish directory: repo root.

## Live CoreBridge price comparison (admins, read-only)

Review prices has a **Compare with CoreBridge** bar for network admins. It reads the materials already in CoreBridge and shows, under each material, what CoreBridge holds now against the new price (`estimatingCost` against our cost, `estimatingPrice` against our selling price). Materials are matched on SKU (the Material Code), then on exact name. There are filters for price changes, no change and new to CoreBridge.

The CoreBridge keys cannot live in the page, so `worker.js` is a small Cloudflare Worker that holds them as secrets, checks the caller is a signed-in admin through Supabase, and forwards **GET requests only** to `developer-api.corebridge.net/api/v1/api/materialpart`. Nothing can be created, changed or deleted in CoreBridge from here.

Set up (once per CoreBridge account):
1. In CoreBridge: Settings → API → API Keys. Create or rotate a key and copy the subscription key and the authentication token (shown once).
2. In Cloudflare, open the Worker for this site → Settings → Variables and Secrets. Add two variables of type **Secret**: `CB_KEY` (subscription key) and `CB_TOKEN` (authentication token). Deploy.
3. In the app: Settings → CoreBridge connection → Test connection.

Never put these keys in `config.js`, the repo or a chat. If the list call from CoreBridge leaves prices out (a "shallow" list), the app reads each matched material one at a time and backs off if CoreBridge answers 429.
