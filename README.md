# +82 BREAKDOWN — Script Breakdown & Draft Scheduling

A 1st-AD-style script breakdown tool with Plus Eight Two branding and a printed-paper design (script text in screenplay Courier, breakdown elements as highlighter marks). Runs entirely in the browser — no install, no account.

**Project manager**: the home page holds multiple projects, each with its own script, breakdown, sheets and schedule. Open, duplicate or delete from the project cards; everything saves automatically to the browser (localStorage). Use **Save** / **Open** to back up or move individual projects between machines as `.breakdown.json` files.

Logo assets live in `assets/` (white original from the Plus 82 site, plus a black ink version generated for the paper theme).

## Run it

**Live**: https://hh-accounts.github.io/plus82-breakdown/ (GitHub Pages, repo `hh-accounts/plus82-breakdown`; push to `main` to update).

Locally: open `index.html` directly, or use the dev server registered in `.claude/launch.json` as **Script Breakdown** on port **3205**.

**Storage & sharing**: projects live in each browser's localStorage (per person, per device — scripts never touch the server). Move a project between devices/people with **Save** → **Open** (`.breakdown.json`). **Share pack** exports a read-only, self-contained HTML file of the sheets + elements + schedule to send to producer/director/crew — opens on any phone, no app or account needed.

## What it does

**Import a script** (paste, or upload `.pdf` / `.txt` / `.fountain` — PDFs are text-extracted locally via pdf.js in `assets/vendor/`). Scene headings like `INT. KITCHEN - DAY` are parsed automatically, and every scene is auto-broken-down into 12 colour-coded departments:

Cast · Extras/Background · Props · Set Notes · Costume · Hair & Make-up · Stunts · Special Effects · Visual Effects · Music/Sound · Additional Labour · Permits & Licences

- **Auto-detection** (⚡): speaking cast from dialogue cues, plus keyword detection for props, stunts, effects, crowds, animals, minors, firearms, drones, etc. A rules engine then anticipates knock-on requirements (firearm → armourer + police notification; rain → rain rig + costume dupes; night exterior → lighting + resident notice; child → chaperone + performance licence…). Hover the ⚡ to see why something was added.
- **Manual tagging**: select any text in the script and choose a department — it's added to the scene and highlighted in that department's colour. Click a chip in the panel to jump to it in the script.
- **Breakdown Sheets**: printable per-scene sheets with all 12 departments colour-coded.
- **Department Elements**: master reports per department (element → scenes → count) to hand to HODs.
- **Draft Schedule**: scenes grouped by location (sub-locations like "WAREHOUSE YARD" board with "WAREHOUSE"), split into day/night units, exteriors front-loaded for weather risk, packed to a target page count per day (stunt/FX-heavy scenes weighted heavier). Two modes: set a **target pages/day**, or set a **number of shoot days** and the app finds the lightest daily page target that fits (it tells you if location/day-night grouping makes the requested count impossible). Each day card shows the strip board, cast required, **what changes if scenes are shot together** (partial-day cast, costume/H&MU/prop state differences, continuity gaps), 1st AD flags, and permits in play. Plus a cast working-days table for hold-day checks.
- **Schedule versions**: **Save version** snapshots the current schedule under a name. Saved versions are frozen — they keep rendering exactly as saved even after the breakdown changes — so you can play with different day counts and compare options. Switch between the live draft and saved versions in the strip above the schedule; delete with ×. Versions are stored inside the project, so they travel with Save/Open, and a Share pack exports whichever version you're viewing.
- **Funding & Support**: profiles the script (length, settings, themes, language, VFX/stunt load, permits) and recommends matching tax incentives & rebate regions, UK public funding, competitions/labs/charities, and other support — each with the rate/offer, eligibility notes, why it matched, and the official site. Assumes a UK production base; figures compiled early 2026 — always verify before building a finance plan. Korean-language/setting detection (including Korean name patterns) surfaces KOFIC, Busan APM and KCCUK routes.
- **Print / PDF** prints whichever tab you're on (sheets one per page).

Everything auto-saved is a *draft* — the tool anticipates, you confirm. Always verify ages, permits and safety requirements with the relevant authorities.
