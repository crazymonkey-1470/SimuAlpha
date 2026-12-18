# True Adam Podcast: prep site

The crew share a whiteboard, an ordered episode plan and personal account settings. The sign-in page retains the show’s artwork. The board and rundown use a compact layout for phones and tablets.

```
frontend/              the site: Vite + React + supabase-js, static, mobile-first (Cloudflare Pages)
worker/ + package.json Railway feed worker: news RSS/Atom, YouTube, podcasts → Supabase (docs/RAILWAY.md)
supabase/migrations/   schema, RLS, seed topics: the contract the producer writes against
supabase/tests/        schema + RLS tests (run on plain Postgres via scripts/test-db.sh)
docs/PRODUCER.md       how to insert items, plus the exact table/column list
.github/workflows/     CI: DB tests + site build
```

## Shared rundown

**Whiteboard** collects text ideas, articles, videos and social links. A caption can go beside the URL. The board shows newest additions first. Open a card for research, editing or shared notes. Stars count as crew votes.

**Episode** starts with the opening quote and history, then sorts topics by votes. Grok orders ties when a current plan exists. Otherwise ties keep their attachment order. **Reorder** supports dragging and arrows. Choose **By votes** to resume automatic ordering. Episodes 1 and 2 are complete. The app reuses or creates Episode 3, then advances after each numbered recording. Older drafts stay untouched.

In **Recording view**, tap a subject for notes or its number to mark it covered. Each screen keeps its own selection. The first checkmark saves the order and shared progress. Reset progress from the prep menu. **Finish episode** lets you review which items to carry. It creates or reuses a planning episode, copies those attachments before detaching them, then marks the old episode recorded. These are separate requests. If interrupted, check both episodes before retrying. No items are deleted.

The site uses the existing crew session, policies and database. No migration is required. Stars belong to the saved item, so a returning link retains its votes. A history note uses the existing history topic. Shared checkmarks and frozen order use a versioned suffix in episode notes, with optimistic concurrency checks. Normal notes survive recording. Realtime changes prompt fresh authenticated reads with a 12-second polling fallback.

### Grok and link titles

New links queue a breakdown. With automatic research off, use **Episode → Organize with Grok** to copy the prompt, open Grok, and paste its JSON reply. An individual link also supports a plain-text reply. The app validates the board revision and IDs before saving a shared plan as a completed research request. Only answers for open requests attached to board items go to the existing research RPC. The plan never attaches new items or overwrites crew choices.

Cloudflare Pages should build from `frontend` with `npm run build`, output `dist`, and publish `functions/` alongside it. Link titles use selected public publishers and oEmbed. Other URLs use a caption, readable URL fallback or research title. Metadata failure leaves the entry intact.

Optional automatic research requires a server-side Pages secret named `XAI_API_KEY` (optional `XAI_MODEL`). Never put a secret in VITE variables. With the secret set, opening the planning episode and adding requests can invoke paid web and X research using the caller’s session. The function sends the episode number and title, board IDs, titles, links, summaries, history flags and up to five pending research questions per call. It skips completed plans unless research is outstanding. This runs on visits and new work, with no unattended scheduler and no privileged database credentials. No API key is needed for manual briefs.

For iOS Share Sheet setup see **Account → Share from iPhone**. The shortcut opens `https://simualpha.com/#/share/<URL-encoded input>` for review. Nothing is written until the user taps Add.

Run `node --experimental-strip-types --test tests/*.mjs` and `npm run build` in frontend with current Node 22 or 24.

## How it fits together

- **Database**: the dedicated Supabase project **`TrueAdamPodcast`** (ref `olzqrpbwayzqyvjeotvz`).
  RLS is on for every table, and the anon role gets nothing. Signed-in users only see data
  if their email is in `allowed_emails`. Hosts can't rewrite text they didn't add.
- **Producer**: writes with SQL (Supabase connector or SQL editor), which bypasses RLS.
  See [docs/PRODUCER.md](docs/PRODUCER.md).
- **Website**: a single-page app (static files on Cloudflare; all data read and written live in
  Supabase) using the *publishable* key only. It reads
  `VITE_TRUEADAM_SUPABASE_URL` / `VITE_TRUEADAM_SUPABASE_KEY` from `frontend/.env.production`.
  These names are deliberately distinct, so leftover `VITE_SUPABASE_*` variables on a host
  can't point the site at a different project. The build refuses `sb_secret_…` /
  `service_role` keys. Login is email + password; there's no SMTP, so no magic links.

## Deploy (Cloudflare Pages)

| Setting | Value |
|---|---|
| Root directory | `frontend` |
| Build command | `npm run build` |
| Build output | `dist` |
| Production branch | `main` |
| `NODE_VERSION` | `22` (Vite 8 needs Node ≥ 20.19) |

No other environment variables are needed. Routing is hash-based (`#/…`), so no SPA
rewrite rules are required.

## Live project status

- Migrations `init`, `highlights_research`, `grok_memory`, `source_inbox` and `digest_tweaks`
  (see `supabase/migrations/`) are applied
  (filenames match the remote history, so `supabase db push` only applies future migrations).
- Auth: public sign-ups disabled, minimum password length 8.
- Crew access: insert into `allowed_emails`, then create users in Authentication → Users →
  Add user with **Auto Confirm User** ticked. See [docs/PRODUCER.md](docs/PRODUCER.md#crew-access).

## Local development

```bash
cd frontend
cp .env.example .env.local   # or rely on .env.production
npm install
npm run dev
```

## Tests

```bash
scripts/test-db.sh   # needs Postgres 15+ server binaries; runs on GitHub's ubuntu runners
```

This applies the migration to a throwaway Postgres (with a small Supabase stand-in) and
checks 203 behaviours: the allow-list, duplicate URLs, topic validation, anon lockout,
host vs. producer edit rights, attribution, highlights, the Grok research queue, Grok's memory,
the source inbox (feed parsing, duplicate stories, feedback, read-once store, digest), and the views.

## Site map

| Route | View |
|---|---|
| #/ | Whiteboard |
| #/episode | Next episode and recording controls |
| #/account | Display name, password, sharing help, notifications, saved preferences and sign out |

The public listener question form remains at #/ask.
