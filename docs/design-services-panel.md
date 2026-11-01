# Spec: Services panel (developer console)

Status: spec only, nothing built. Limits checked against the official pages on 2026-11-01; re-check before shipping, they change.

## Goal
One small table in the developer console that shows the outside services the product runs on: what each is for, its free limit, and a progress bar of how much is used. Short words, readable at a glance.

## Content (v1: three rows)
| Service | Purpose (2 words) | Free limit | Bar shows |
|---|---|---|---|
| Google Cloud Run | Backend hosting | New-account credit (about 300 USD, 90 days; the owner's console shows the exact amount and end date). Cloud Run monthly free tier: 2 M requests, 360,000 GB-s memory, 180,000 vCPU-s | Credit used (typed) |
| Vercel | Frontend hosting | Hobby: 100 GB traffic per month, personal and non-commercial use only | Traffic used this month (typed) |
| Clerk | Sign-in | Hobby: 50,000 monthly retained users | Users counted (live, see below) |

Notes:
- Clerk counts retained users (a user who returns 24 h or more after sign-up). The earlier figure of 10,000 was wrong.
- The limits are data, not code: one config list (`SERVICES`) with id, name, purpose, limit text, limit number, unit, source, official-page link. Changing a limit edits one line.
- Vercel Hobby is non-commercial only: show it as a short `Callout` under the table, not as a bar.
- Clerk runs on development keys today: the same callout notes that production keys are a separate Clerk instance with its own count.

## Where usage comes from
| Service | v1 | Later |
|---|---|---|
| Clerk | Live: a read-only backend route returns the Clerk total user count (upper bound of retained users). Uses the Clerk key the backend already holds. Developer role only. | none needed |
| Cloud Run | Typed in the panel (credit used, from the Google billing page) | Request count via Cloud Monitoring (needs a service account) |
| Vercel | Typed in the panel (traffic used, from the Vercel usage page) | Vercel usage API (needs a token and team id) |

Typed values: stored per browser (local storage) with the date they were entered, shown as "typed 3 Nov". Stale after 7 days: the bar fades and the date turns into a warn tag. No typed value yet: the bar is empty and says "Not set". If the live Clerk call fails: the row says "Unavailable", never 0.

## Where it goes
Overview, as a new tab "Services" next to Usage, Answers and API gaps (option B). Alternatives for the owner to pick from, as running demos: A) a tile at the bottom of the Now tab, C) its own rail item. Pick before building.

## Behaviour
- Table columns: Service, Purpose, Free limit, Used (bar plus "42 of 100 GB · 42%").
- Bar tone from tokens: under 70% `--ok`, 70 to 90% `--warn`, over 90% `--bad`. Also shown as text, so colour is not the only signal.
- One "Edit" action per typed row opens a small number field (`NumberField`) and a Save; no page reload.
- Row link "Open usage page" to the service's own dashboard (opens in a new tab).
- Layout: `TileGrid` / `Tile`; table is `ScrollList` in data mode. Check at 1500 px and the narrow pane, light and dark.

## Design system
- New component `UsageBar` in `frontend/src/design-system/data/` (props: `value`, `max`, `unit`, `tone` override, `label`; role `progressbar` with `aria-valuenow`). Tokens only; add catalogue row in its README, a block on `/dev/design-system`, export from `index.ts`.
- Reuse: `Tile`, `TileGrid`, `ScrollList`, `Callout`, `StatusTag`, `NumberField`, `ActionLink`, `InfoIcon`.

## Files (when built)
- `frontend/src/design-system/data/UsageBar.tsx`, `index.ts`, `README.md`, design-system page block
- `frontend/src/features/dev-console/modules/overview/Services.tsx`, `services-logic.ts`, `services-logic.test.ts`, one entry in the Overview `TABS`
- `backend/api/routers/` small route (`GET /services/clerk-users`), guarded by `require_developer`, plus a test
- Not touched: `Dockerfile`, `vercel.json`, `.gcloudignore`, `.vercelignore`, `scripts/deploy-*.sh`

## Tests
- Logic: percentage, tone thresholds, stale check, "Not set" and "Unavailable" states.
- Component: `UsageBar` accessible values; panel renders three rows.
- Backend: route returns 401/403 without a developer; returns the count; Clerk failure gives an error the UI shows as "Unavailable".
- Privacy: no keys, account names, emails or personal paths in code, docs or examples.

## Effort
About 25 minutes with one Sonnet subagent plus about 10 minutes for layout demos first; modest token cost.

## Open questions
1. Layout A, B or C (default B).
2. Live Clerk count, or typed only (default live).
3. Should the typed-value store move to the backend later so all developers see the same numbers (default no, per browser).
