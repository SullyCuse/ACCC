# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

---

## AudioChainHiFi Project Constraints

Project-specific rules that override or extend the principles above.

### Architecture
- **Function timeout: the real ceiling is ~30 s.** Netlify's synchronous function limit is 60 s and not configurable (per Netlify docs, checked 2026-10-02), but the edge proxy returns **HTTP 504 "Inactivity Timeout"** (an HTML page, so the client throws `Chain: <HTML>…`) when a function sends no bytes for ~30 s. Measured 2026-10-02: chain calls at effort medium on an 11-component system 504'd at 30.4–31.1 s (PR #77, closed). Keep every analyzer function well under 30 s on the largest realistic system, including when several run at once. (`netlify.toml` has no timeout setting; the old per-function `timeout = 10` blocks did nothing and were removed.) Within that ceiling, the constraint is user wait time: an analysis runs `analyze-specs`, then `analyze-chain` + `analyze-summary` in parallel, so total wait ≈ specs + the slower of chain/summary. Measured live 2026-10-02 on Sonnet 5.5: **~12 s** for an all-DB 6-component phono system (specs ~1 s, chain ~10 s, summary ~11 s); expect up to ~20–25 s when specs needs AI lookups (~8–9 s) and the chain is long (up to ~15 s). A large 11-component / 9-connection system measured **~20–30 s** on 2026-10-02 after the chain/summary caps went to 4000 (specs ~7–8 s, chain ~12–16 s, summary ~9–22 s). (Before the Sonnet 5.5 switch it was ~15–27 s.) With **no** components in the DB, an 11-component / 8-connection system measured **~30–33 s** live on 2026-10-03 after the analyze-specs cap went to 2500 (specs ~13–17 s, chain ~14–16 s, summary ~15–17 s); every function stayed under the 30 s ceiling, but this is the worst realistic case for user wait. Re-timed live 2026-11-28 (same shape: 11 non-DB components, 8 connections, 3 runs, after the ≤1 s event log was added): **~23–24 s** total (specs ~11.6–12.1 s, chain ~10.8–12.3 s, summary ~6.7–8.1 s), no truncation, no 504s. An 18-component / 20-connection home-theater system (14 non-DB parts) truncated analyze-specs on every run at ~21–24 s (38–42 s total) until PR #148 split the AI lookup into parallel batches of ≤5; on the deploy preview 2026-11-28 it measured specs ~10–15 s, chain ~19.5–22.8 s, summary ~7–8 s, ~30–38 s total. PR #149 batched analyze-chain's connections the same way (≤5 per parallel call): chain ~10–11 s, total ~21–24 s on the deploy preview. PR #150 held chain bullets to exactly two sentences (figures, then verdict; "1–2 sentences" and "never 3" wordings were ignored): live chain ~5.5–6.5 s, total ~19–22 s. Never increase token limits without estimating generation time first (Sonnet ~70 tok/s, Haiku ~150 tok/s).
- **Three functions** run on every analysis:
  - `analyze-specs` — Sonnet 5.5 at low effort, 2500 tokens, server-side fallback — fetches component specs from Supabase `component_specs` first, AI only for components not found (in parallel batches of at most 5 components, 2500 tokens each)
  - `analyze-chain` — Sonnet 5.5 at low effort, 4000 tokens, server-side fallback — analyzes each signal chain connection (in parallel batches of at most 5 connections, 4000 tokens each, joined under one header)
  - `analyze-summary` — Sonnet 5.5 at low effort, 4000 tokens, server-side fallback — grades, phono chain calc. **The Overall score is computed in code** (`computeScore()`: 10, minus 2/4 for an Acceptable/Poor impedance or sensitivity grade from the model, minus 1/3 for Borderline/Poor resonance; floor 1; no score if nothing was graded) and prepended to the text as `OVERALL SCORE: X/10`, the line the page already reads; the prompt no longer asks for a score. Each grade line carries a short reason (`IMPEDANCE MATCH: Acceptable — <reason>`); the function also returns `breakdown` (`[{check, grade, reason, points, look}]`, costliest first; `look` = the recommendation whose `{tag}` matches — impedance → `impedance`, sensitivity → `gain`/`power` — or the Phono chain section), which `renderScoreBreakdown()` in `index.html` draws under the score cards (see **Score breakdown table** below). **Resonance is computed in code** (`computeResonance()` in `analyze-summary.js`: parses the specs blocks, total mass = arm + cartridge + 1 g, 100 Hz compliance ×1.7, grades Good 8–12 / Borderline within 1 Hz / Poor) and injected into the prompt for the model to copy — edit the formula there, not in the prompt, recommendations
- `analyze-specs` runs first; its output (`specsText`) is passed to `analyze-chain` and `analyze-summary` so all three use the same confirmed spec values
- **`compare`** — a separate, standalone function (NOT part of the analysis flow) powering the `/compare` page. Sonnet 5.5 at low effort, 2000 tokens, with server-side fallback (`fallbacks: "default"`); reads the same Supabase `component_specs` table as `analyze-specs` (shared `getCorrections`/`loadRows` from `_lib/spec-db.js`; its own `findCorrection` copy) and sets `verified:true` on a match so the UI can badge it. Switched from Haiku 4.5 on 2026-10-02 after a 20-component test against verified rows: same number of correct specs, ~40% fewer wrong ones, similar speed.

- **`component-lookup`** — standalone, no AI, NOT part of the analysis flow. Powers the `/calculators/compatibility-checker` page: `GET ?kind=amp|speaker|cartridge|phono|source|ampin&q=<name>` searches `component_specs` by name (anon key, every word must match, 8 results) and returns numbers parsed from the free-text specs by `netlify/functions/_lib/parse-specs.js`. Parsers return `null` rather than guess; the page leaves those fields blank for the user. The pass/caution/poor rules live in `calculators/compat-rules.js` (pure functions, shared by browser and Node). Gain staging (PR #227): `source` (DAC/CD/streamer max output, `{rca, xlr}` V rms, fixed output preferred over a variable maximum) vs `ampin` (amplifier input sensitivity for rated output, `{rca, xlr}` V; named line inputs win, phono/tuner/mic/pre-out figures skipped); `sourceAmp()` grades headroom 20·log(source ÷ sensitivity): ≥0 dB good, −6–0 dB caution, below −6 dB poor; logged as `source` and `amp`. Coverage 2026-12-12: sources 64% (631/985), amps 56% (1,463/2,592; many rows publish no sensitivity). Parser coverage measured 2026-11-12 over the DB: speakers ~90% sensitivity/nominal and ~70% recommended power, amps ~39% power8 / ~47% power4 (many "amplifiers" are headphone amps), cartridges 100%, phono stages ~55%. Spot-checked 2026-11-12 against manufacturer pages: speakers and cartridges matched; amps and phono stages had parser bugs (IHF dynamic rows read as rated power, SNR rows read as gain, MC support wrongly "no") that are now fixed. After any parser edit run `node scripts/parser-check.js` (needs `SUPABASE_URL`+`SUPABASE_ANON_KEY` or `SUPABASE_ACCESS_TOKEN`+`SUPABASE_PROJECT_REF`): it prints coverage and diffs every row's parsed values against `scripts/parser-baseline.json`, exiting 1 on any change — review each changed row, then `--save` a new baseline (also after loading new rows). Coverage 2026-11-28 (2,006 rows): amps 59% power8 / 38% power4, speakers 88% sensitivity / 92% nominal, cartridges 100% output, phono 33% MM gain / 31% MC gain, 86% MC support known, 47% MC load (after PR #146; most remaining phono rows publish only input voltages with no output reference, so gain can't be derived).
- `_lib/log-event.js` (PR #106) logs one anonymous row per analysis/compare to `analysis_events` (names, categories, verified flag, country; no IP). It waits at most 1 s and never throws; disclosed in `privacy.html`. `analysis_events.source` is `analyzer`, `compare`, `checker`, `specs` or `import` (check constraint `analysis_events_source_check`); analyzer rows also set `run_id` (random per analysis; `analyze-summary` writes one `analysis_results` row with the same id: score, impedance/sensitivity grades, resonance grade + Hz, and `issues`, the `{tag}` it asks the model to put on each recommendation (fixed `ISSUE_TAGS`, stripped from the text before it reaches the page); re-analyze runs send no `run` and log nothing) and `connections` (`[{from,to,type}]`, ends = positions in `components`, type checked against `_lib/conn-types.js`, the shared copy of the `#conn-type` list; column-level anon INSERT grant); checker rows also set `action` (`pick` = a database component chosen, `result` = a pairing first produced a verdict; typed-by-hand parts are stored as `(typed)`). The checker page posts them to `checker-event.js`. Every `component_specs` row now has a `category` (the 51 uncategorized rows were backfilled 2026-11-12); keep setting it on new rows, since the checker's lookup is category-scoped.

- **Recently added specs** (no AI, PR #124): `recent-additions.js` (function, GET, cached 10 min) groups the newest 1,000 `component_specs` rows into brand batches (same `created_at` day + shared leading name words) and returns the latest 6 plus the total; `/recent-additions.js` renders it on Compare (models in a Compare category are buttons that open it with the model added; map in `RA_CAT`) and on the checker (plain list). Hidden if the call fails. Brand batches rely on `created_at`, so keep inserting new rows rather than renaming old ones when loading a brand.

- **Specs database page** (`/specs` = `specs.html`, no AI): `spec-search.js` GET `?q=&category=` searches `component_specs` by name (every word must match, 30 names, cached 5 min); `?name=<exact>` returns one full row and logs an `analysis_events` row with `source = 'specs'` (the table's `source` check constraint includes `specs`); `?brands=1` returns every manufacturer with its row count (all names paged in, cached 15 min) and `?brand=<name>` lists that manufacturer's models (cached 15 min) for the browse-by-manufacturer dropdown (PR #159). The brand is the first word of the name, or a multi-word brand from `MULTI_WORD_BRANDS` in `netlify/functions/_lib/brands.js` (shared with `scripts/build-brands.js`) — add new multi-word brands there when loading them. `/specs/brands/` (`specs/brands/index.html`) is a static, crawlable list of every manufacturer with model counts and categories, linking to `/specs?brand=`; `.github/workflows/brands.yml` regenerates it every Tuesday, Thursday and Saturday (07:00 UTC) with `scripts/build-brands.js` (anon key; commits the page and its sitemap lastmod only when the list changed; run it by hand after loading a brand). The page shows the sheet with a ✓ Reported badge, PNG export via html2canvas (same SRI pin as Compare) and Print / Save as PDF via a print stylesheet; `?name=` / `?q=` deep links, canonical `/specs` (no per-component pages, by choice, for AdSense thin-content reasons). Keep its category `<select>` and `CATEGORIES` in `spec-search.js` in step with the DB's categories. Its `AFFILIATES` map is a third copy (with index.html and compare.html).

- **Saved-system alerts** (no AI, PR #123): opt-in "Remember this system on this device" after an analysis stores `{components, connections, dbNames, specHashes, savedAt}` in `localStorage` key `achf_saved_system` (index.html only; disclosed in `privacy.html` §4). On later visits `checkSavedSystem()` POSTs `{components, checkOnly:true}` to `analyze-specs`, which returns `{dbOk, dbNames, specHashes}` with no AI call and no usage-log row; the bar above the analyzer lists components that newly matched the DB or whose specs fingerprint (sha1 of the DB specs JSON, 12 hex) changed. Never auto-runs the analysis; skipped on `/s/` links. Re-analyzing a system sharing ≥half its component names refreshes the saved copy.

- **Trends page** (`/trends/`, no AI, PR #122): static `trends/index.html` regenerated on the 1st of each month by `.github/workflows/trends.yml` → `scripts/build-trends.js`, which calls the Supabase function `trends_summary(from, to)` (source in `scripts/trends.sql`, applied by hand; keep in sync). The 3-visit privacy floor lives in that SQL; `anon` may execute it but has no SELECT on `analysis_events`. Rows carry `visit_id` (random 16-hex per page load, memory only, sent by index/compare/checker) and each component's `db_name` when matched. `totals` also counts imports (`source = 'import'`, PR #154; shown as its own stat tile). Hidden (noindex, unlinked) until `PUBLISHED = true` in `build-trends.js`; publishing also needs a sitemap entry and site links.

- **Import from image or PDF** (`import-diagram.js`, standalone, NOT part of the analysis flow): the analyzer's Step 1 "Import from image or PDF" button sends a JPEG/PNG/WebP image (resized in the browser to 2000 px on the long edge, JPEG 0.85) or a PDF (≤4 MB) as base64 to Sonnet 5.5 at low effort, 6000 tokens, server-side fallback, with structured output (`output_config.format` json_schema whose enums are `TYPES` and `_lib/conn-types.js`). It returns `{components:[{type,name}], connections:[{from,to,type}], notes:[]}` (the share-system shape) after dropping bad indices, self-links and second cables between the same pair; the page calls `restoreSystem()` and shows the notes for the user to check. Never auto-runs the analysis and never stores the file; a non-empty import logs one `analysis_events` row with `source = 'import'` (names, categories, cable types in `connections`, `visit_id`; no `db_name`/`verified`, since no DB match runs, so Trends' top-component and pairing lists don't count imports) (disclosed in `privacy.html` §2). Keep its `TYPES` in sync with `#comp-type`.

- **Shared systems** (no AI): the analyzer's "Share this system" button POSTs `{components:[{type,name}], connections:[{from,to,type}]}` (indices, not ids) to `share-system.js`, which validates against fixed type lists (keep `TYPES` there and `_lib/conn-types.js` in sync with the `#comp-type` and `#conn-type` selects) and stores it in `shared_systems` under a random 8-char id. `_redirects` rewrites `/s/*` to `/` (200) and `index.html`'s `loadSharedSystem()` fetches `get-system.js` and rebuilds the system; it never auto-runs the AI analysis. Each `get-system` call inserts a row into `shared_system_views` (anon INSERT+SELECT only; no IP or user agent) and returns the running `views` count, which the page appends to its shared-note; the response is `no-store` so every open is counted (link-preview bots that don't run JS aren't). Counting is capped at 1 s and never fails the load. `netlify.toml` sends `X-Robots-Tag: noindex` for `/s/*`. Anon has INSERT+SELECT on `shared_systems` only (no TRUNCATE etc.; new tables inherit extra default grants, so revoke them).

- **Published files:** `netlify.toml` publishes the repo root, so its build command deletes repo-only files (`scripts/`, `_rescued/`, `CLAUDE.md`, `README.md`, `package.json`) from each deploy, and `_redirects` 404s `/netlify/*` (function source; still reachable with other letter case, e.g. `/Netlify/…`, since redirects match case exactly — it holds no secrets). Add any new repo-only top-level file or folder to that command. Never put secrets in tracked files.

### Token limits and measured times — never change limits without re-timing
Times measured on production, 2026-10-02 (3 runs each). Practical limit is ~30 s per function (edge inactivity timeout), not the documented 60 s.
| Function | Model | Max tokens | Measured time |
|---|---|---|---|
| analyze-specs | claude-sonnet-5-5 (effort low) | 2500 | ~0.2–1.4 s all-DB; ~8–9 s when AI looks up 5 components; ~13–17 s live for 11 non-DB components (~10–13 s on deploy preview; output up to ~1,700 tokens, measured 2026-10-03); ~11.6–12.1 s live for the same case on 2026-11-28. ~10–15 s for 14 non-DB components in 3 parallel batches (PR #148). 1500 truncated 2 of 9 such runs silently (markdown, no error) — a max_tokens stop now appends a "Spec Lookup Incomplete" notice |
| analyze-chain | claude-sonnet-5-5 (effort low) | 4000 | ~9–15 s with 4–5 connections, ~12–16 s with 9; ~10.8–12.3 s with 8 for 11 non-DB components (2026-11-28); ~5.5–6.5 s with 20 in 4 parallel batches (PRs #149/#150) (runs in parallel with analyze-summary); 700 truncated Sonnet output, 1500 truncated the 9-connection system |
| analyze-summary | claude-sonnet-5-5 (effort low) | 4000 | ~4.9–6.5 s for a 5-component phono system after the computed score + per-grade reasons (PR #236, preview + live 2026-12-16); ~9–12 s small systems; ~9–22 s for 11 components; ~6.7–8.1 s for 11 non-DB components (2026-11-28). 1500 left ~0–300 chars of text on 11 components (thinking ate the budget → "No content") |
| import-diagram | claude-sonnet-5-5 (effort low, structured output) | 6000 | ~7–8 s for an 18-component / 20-connection diagram (JPEG or PDF), ~2 s for a non-audio image (deploy preview + live, 2026-11-28) |
| compare | claude-sonnet-5-5 (effort low) | 2000 | ~7–10 s per component, up to ~14 s with 6 in parallel (measured on deploy preview 2026-10-03; output 909–1,247 tokens). 1100 truncated 11 of 18 test calls for DACs/amps ("Malformed JSON: unmatched braces") |

All five AI functions use Sonnet 5.5 (the original four switched 2026-10-02; import-diagram added 2026-11-28). Sonnet 5.5 thinks by default and is wordier than Haiku/Sonnet 4.6: always set `output_config.effort`, read only `type: "text"` content blocks (never `content[0].text`), and re-check for truncation (`stop_reason: "max_tokens"`) after any prompt or limit change. The old 650/700-token caps truncated every test run. **Thinking counts against `max_tokens`**, so the cap must cover thinking + text for the largest system, not just the visible output. `analyze-chain`/`analyze-summary` return `truncated: true` on `stop_reason: "max_tokens"`, and `aiText()` in `index.html` appends a "cut off, please re-run" notice to that section.

**When output grows with the size of the system, batch instead of raising the cap.** `analyze-specs` (components needing AI) and `analyze-chain` (connections) split their work into evenly sized batches of at most 5 and call the model in parallel (PRs #148/#149); one call for 14 non-DB components hit `max_tokens` at ~21–24 s, and a bigger cap would have passed 30 s. Each batch keeps the full cap and truncation handling. Reference system for timing large builds: the 18-component / 20-connection home-theater system (Arcam AVR11 + PA410, Unison Unico 150, Denafrips Pontus 15th, Klipsch RP series, …; 14 parts not in the DB): live 2026-11-28 after #148–#151, specs ~11–14 s, chain ~5.5–6.5 s, summary ~7–8 s, total ~19–22 s.

**Prompt length rules need structure, not adjectives.** "Keep each bullet to 1–2 sentences" and "1–2 sentences, never 3" were ignored once chain calls were batched (3–5 sentences, or choppy 3-sentence bullets); "exactly two sentences: first the key figures, then a short verdict" held (0 of 60 over on preview, 1 of 60 live). Measure sentence counts over several runs after any wording change.

**Read HTTPS responses as UTF-8.** Every `https.request` reader calls `res.setEncoding("utf8")` before its `data` handler (PR #151). Appending raw Buffer chunks to a string corrupts any multi-byte character split across two chunks ("4 ��" for "4 Ω"); keep that line in any new function.

### index.html rules
- **JS syntax verification is mandatory** before delivering any `index.html` edit. Use `node vm.Script` — the Python brace counter is unreliable when string literals contain `{` or `}`:
  ```
  node -e "const vm=require('vm'),fs=require('fs'),h=fs.readFileSync('index.html','utf8');try{new vm.Script(h.slice(h.lastIndexOf('<script>')+8,h.lastIndexOf('</script>')));console.log('OK');}catch(e){console.log('ERROR:',e.message);}"
  ```
- **All `<` and `>` in JS regex patterns** must use unicode escapes `\u003C` / `\u003E` — bare angle brackets inside `<script>` tags break the HTML parser silently
- **No bare `</` string literals** in JS — the HTML parser terminates the script block on any `</` sequence
- `index.html` has no test suite — Surgical Changes is especially critical here; one stray `}` can break the entire page

### Corrections database rules
- **Corrections live in the Supabase `component_specs` table** (migrated from a hardcoded inline object in PR #8). `analyze-specs.js` and `compare.js` fetch them live at runtime via `_lib/spec-db.js` (PR #206): `getCorrections()` pages in **names only** (cached 5 min) for matching, then `loadRows()` fetches specs + `source_url` for just the matched rows in one `name=in.(…)` query; both requests ask for gzip. Never go back to downloading every spec sheet (7.2 MB at 7,295 rows, ~2.4 s after cache expiry against the 3.5 s budget; names-first measured ~1.0–1.8 s) — there is no longer a `corrections = {}` object in the file, and no `corrections.json`.
- To add or update a spec: upsert into `component_specs` — `insert into component_specs (name, specs) values ('<name>', '<json>'::jsonb) on conflict (name) do update set specs = excluded.specs;` — via the Supabase MCP `execute_sql` or the Supabase dashboard. No code deploy needed.
- `name` is the match key (UNIQUE, case-sensitive in the DB); `findCorrection()` applies case-insensitive + fuzzy matching at runtime.
- **New tables need explicit grants** (Supabase change, effective 2026-10-30): any new `public` table created after that date is unreachable via the Data API until granted. Grant only what the site uses in the same SQL that creates the table — e.g. `grant insert on public.<table> to anon;` for write-only tables like `spec_submissions`, `grant select` for read tables like `component_specs` — plus `grant select, insert, update, delete on public.<table> to service_role;`. An RLS policy is still required on top of the grant. Existing tables are unaffected.
- Two submission paths feed corrections: the **"Suggest a Spec Correction"** modal writes structured rows to the `spec_submissions` table (via the `submit-correction` function); the **"Edit Component Specs"** modal (analyzer only) emails the owner a ready-to-run `component_specs` upsert (the `db-upsert-sql` field).
  - The Suggest modal is SHARED verbatim between `index.html` (analyzer) and `compare.html` (per-card "Report Inaccuracy" opens it, prefilling the component name). Both post `{component_name, proposed_specs, submitter_email, notes, source_url}` to `submit-correction`. Keep the modal markup, IDs (`suggest-*`), and `openSuggestModal/closeSuggestModal/submitSuggestion` identical across both files when editing.
  - A submission needs a name plus EITHER typed `Key: Value` specs OR a `source_url` (spec-page URL) — specs are optional when a URL is given. `spec_submissions.source_url` (added 2026-07-18) stores it; it is captured for manual review, NOT auto-extracted.
  - The "Edit Component Specs" modal has two actions: **Re-analyze Only** (`applySpecCorrections(false)`, local re-run, no submission) and **Re-analyze & Submit Correction** (`applySpecCorrections(true)`, also emails the upsert).
  - **Submission provenance:** `openSuggestModal(prefillName, via)` stashes `via` in `_suggestVia`; `submitSuggestion` sends it as `submitted_via`, which `submit-correction.js` folds into `notes` (`… · Submitted via <via>`). Analyzer passes `'Analyzer'`; compare passes `'Compare — <category>'`.
  - **Display provenance (reported vs AI):** ONLY DB-sourced components are badged **✓ Reported**; unbadged = AI-generated (implied, explained by the legend/disclaimer — do not add an "AI-generated" badge). Compare uses `d.verified` (from `compare.js`) on the card + table (`.verified-badge`). Analyzer: `analyze-specs.js` returns a `verified` array of matched component names → client stores `window._verifiedNames` → `renderCompSpecs` badges each verified block (only blocks WITH a `(Type)` header, so notice/banner blocks stay unbadged).
  - **"Verified specs are for <DB name>" note:** when the typed name matched a *differently named* DB row (names differ after lowercasing and stripping non-alphanumerics, e.g. "Fosi V3" → "Fosi Audio V3"), the ✓ Reported badge gets a note naming the row. Compare: `compare.js` sets `verifiedName` → `.verified-note` on card + table. Analyzer: `analyze-specs.js` returns `verifiedAs` `{typedName: dbName}` → `window._verifiedAs` → `renderCompSpecs`. Exact matches get no note. Both `findCorrection` copies return `{name, specs}`.

### Score breakdown table
"How this score was worked out" (PR #236) sits in `#score-breakdown` inside `#results-scores`, under the three score cards. It is drawn by `renderScoreBreakdown(score, rows)` from the `breakdown` array `analyze-summary` returns; the page never recomputes points.
- **Data path:** `renderResults(text, breakdown)` → `renderScoreCards(text, breakdown)` → `renderScoreBreakdown()`. Both callers pass `summaryData.breakdown`: `analyze()` and the Edit Specs re-analyze (`applySpecCorrections`). A new caller that leaves it out gets the cards with no table. That is also what happens with no score or an empty breakdown (all checks N/A).
- **Rows:** check, grade (coloured `score-good/ok/bad`) with the model's reason in small text under it, points (`−N` or `0`), and "Where to look", then a total row ("Starts at 10" → `X/10`). Rows that cost nothing say "Nothing to do". The resonance reason is built in code (`6.6 Hz (target 8–12 Hz)`), not by the model.
- **Links:** each `look` is stored in `window._scoreLooks` and the button calls `goToScoreLook(i)`. That finds the `.panel-sub-hdr` whose text matches `look.section` ("Issues & recommendations" or "Phono chain"), scrolls to its `n`th `<li>` (or the header when there is no `n`) and flashes it yellow. It depends on those header labels and on recommendations rendering as `<li>`; rename a section label in `renderResults`/`applySpecCorrections` and the links stop working. When no recommendation carries the matching `{tag}`, the server sends no `n`, and the link says "See recommendations".
- **Score cards show the grade only:** `renderScoreCards()` cuts the reason off with `gradeOf()`. The card colour checks for "good" or "poor" anywhere in the string, so "Acceptable — good headroom" would otherwise turn green.
- **Phones:** below 600 px the "Where to look" column (`.sb-look-h` / `.sb-look-c`) is hidden.
- **Print:** `printReport()` copies `.score-row` and `.score-bd` from `#results-scores` into the report window, which has its own `.score-bd` CSS in its inline stylesheet. Before PR #236 it looked in `#results-content`, so the printout never had scores. Keep both style blocks in step when restyling the table.

### Signal chain diagram rules
- All `<` / `>` in SVG/HTML strings built in JS must use the `esc()` function or template literals — never raw angle brackets
- **Layout comes from the connections, not component types** (PR #69). Do not reintroduce type-based Digital/Phono/shared columns: an "Other" source (e.g. an iPad into a DAC) fell into the shared chain and rendered below the speakers. `buildDiagram()` puts each component one row below the deepest component feeding it (sources drop to just above what they feed). Connections that skip a row route through waypoint slots, and rows are ordered to reduce crossings.
- Tonearm/cartridge connections are remapped to the turntable (they render inside its box). Row heights use `boxH()`, which includes the turntable's tonearm + cartridge sub-items.
- **One line per connection**, each with its own arrowhead and its own port on the box edge. Never merge several inputs into a shared line: each cable is a distinct type.
- **Loops are drawn, not dropped** (PR #141). A connection that closes a loop (e.g. amp rec-out → cassette deck → amp) is left out of the row layout but drawn as a return line: out of the source's bottom, up a lane to the right of every box, and down into the target's top. Rows that receive one get extra space.
- **Line colour = cable type** via the `CABLE` map; Bluetooth and Wi-Fi are dashed. A key of the types in use is drawn inside the SVG so Print/PNG export includes it. When adding an option to the `#conn-type` select, add it to `CABLE` too (unknown types render grey).
