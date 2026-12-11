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

Live site: https://pricelist.systemservice.co.uk (the original https://pricelist-importer.openletters.workers.dev address also still works).
To use another address: Cloudflare → Workers & Pages → pricelist-importer → Settings → Domains & Routes → Add → Custom domain (the domain's DNS must be on Cloudflare), then in Supabase → Authentication → URL Configuration set the Site URL and add the new address to the Redirect URLs.

## Live CoreBridge comparison (one connection per centre, read-only)

Review prices has a **Compare with CoreBridge** bar. It reads the materials already in the selected centre's CoreBridge account and shows, next to each material, what CoreBridge holds now (`EstimatingCost`, `EstimatingPrice`) against the new cost and selling price, with a change badge. **Review changes** lists the cost or price changes to make in CoreBridge, biggest first, to copy or download as CSV. Materials are matched on SKU (the Material Code), then on exact name.

Each centre has its own CoreBridge account, so each centre has its own keys. Admins connect them in **Settings → CoreBridge connections**. Centre users can then use Compare for their own centre only.

How it is kept safe: the keys never reach the page or the browser. `worker.js` (a Cloudflare Worker) checks the caller with Supabase, tests the keys against CoreBridge, encrypts them with AES-GCM (the centre name is bound into the ciphertext) and saves only the encrypted copy in `cb_connections`. To read materials it decrypts them in memory and sends **GET requests only** to CoreBridge. Nothing in CoreBridge can be created, changed or deleted from here.

One-off setup:
1. Supabase SQL Editor: run `supabase/cb_connections.sql`.
2. Make an encryption key (Terminal: `openssl rand -base64 32`). In Cloudflare, Worker → Settings → **Variables and secrets** (the runtime section, not the Build section) add a **Secret** named `CB_ENC_KEY` with that value, then deploy. Keep a copy: without it saved keys cannot be unlocked.
3. In the app: Settings → CoreBridge connections → Connect, per centre.

The older `CB_KEY` and `CB_TOKEN` secrets are no longer used and can be deleted.

## Network overview (head office)
The Network tab shows every centre at a glance and can read each connected centre's CoreBridge (read only) to compare its costs with the latest pricelist that centre uses. To keep the check results for every head office device, run `supabase/cb_checks.sql` once in the Supabase SQL editor. Without it the results are kept in the browser only.
