# True Adam Podcast: prep site

A private, shared newsroom for Freddy, Stew and Mike for the week between episodes. It has
topic tabs, saved articles with summaries and talking points, a "this week" pile, episode
planning, and comments. The producer fills it from the database side; the hosts browse,
add their own finds, comment, and mark items used.

**Look:** a Renaissance reading room. Plaster ground, fresco pigments (lapis, vermilion,
terre verte, old gold), gilt frames, Roman capitals (Cinzel) for labels and buttons, and
Garamond for reading (Cormorant Garamond for titles, EB Garamond for body). Summaries
open with a red drop cap, and talking points carry red Roman numerals. The Home and
sign-in pages are headed by Michelangelo's *Creation of Adam* (public domain, Wikimedia
Commons): the hands on phones, both figures on wider screens.

```
frontend/              the site: Vite + React + supabase-js, static, mobile-first (Cloudflare Pages)
worker/ + package.json Railway feed worker: news RSS/Atom, YouTube, podcasts → Supabase (docs/RAILWAY.md)
supabase/migrations/   schema, RLS, seed topics: the contract the producer writes against
supabase/tests/        schema + RLS tests (run on plain Postgres via scripts/test-db.sh)
docs/PRODUCER.md       how to insert items, plus the exact table/column list
.github/workflows/     CI: DB tests + site build
```

## Shared rundown

Open `#/` for the next planned episode. Paste a link, add an optional caption alongside it, or type a subject. A star is a crew member’s vote. Ties keep their attachment order. **Reorder** supports dragging and arrows. Choose **By votes** there to return to voting. Opening quote and history always precede discussion. The earlier prep room remains at `#/home`.

In **Recording view**, tap a subject for notes or its number to mark it covered. Each screen keeps its own selection. The first checkmark saves the order and shared progress. Reset progress from the prep menu. **Finish episode** lets you review which items to carry. It creates or reuses a planning episode, copies those attachments before detaching them, then marks the old episode recorded. These are separate requests. If interrupted, check both episodes before retrying. No items are deleted.

The site uses the existing crew session, policies and database. No migration is required. Stars belong to the saved item, so a returning link retains its votes. A history note uses the existing history topic. Shared checkmarks and frozen order use a versioned suffix in episode notes, with optimistic concurrency checks. Normal notes survive recording. Realtime changes prompt fresh authenticated reads with a 12-second polling fallback.

### Grok and link titles

The site queues new links and follow-ups in research_requests. **Grok’s picks → Grok tools** keeps the manual brief and reply flow working on any static host. Replies go to the inbox for crew review. For a bot writing directly, follow docs/GROK.md.

Cloudflare Pages should build from `frontend` with `npm run build`, output `dist`, and publish `functions/` alongside it. Link titles use selected public publishers and oEmbed. Other URLs use a caption, readable URL fallback or research title. Metadata failure leaves the entry intact.

Optional automatic research requires a server-side Pages secret named `XAI_API_KEY` (optional `XAI_MODEL`). Never put a secret in VITE variables. With the secret set, opening the planning episode and adding requests can invoke paid web and X research using the caller’s session. The function sends episode topics, pending requests with links and relevant news to the model. It checks recent suggestions before asking for daily picks. This runs on visits and new work, with no unattended scheduler and no privileged database credentials. No API key is needed for manual briefs.

For iOS Share Sheet setup see **Menu → Share from iPhone**. The shortcut opens `https://simualpha.com/#/share/<URL-encoded input>` for review. Nothing is written until the user taps Add.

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

| Route | What |
|---|---|
| `#/` | Globe hero with the next recording, **This week** pile (flags a missing fun fact or guest), latest inbox |
| `#/t/<slug>` | Topic tab: inbox + this week, used, archived, all |
| `#/i/<id>` | One item with comments (shareable link) |
| `#/add` | Add an item (article, video, note, fun fact, guest idea) |
| `#/episodes`, `#/e/<id>` | Episode ideas: attach items, checklist (date, guest, fun fact, 3+ discussion items), mark all used |
| `#/feed` | Source inbox (fresh headlines from trusted feeds, grouped by story; Discuss / More like this / Not interested), plus Starred and Pitches |
| `#/sources` | The RSS/Atom sources, their health, and (producer) add, pause, remove, fetch now |
| `#/research` | Grok research queue (ask, copy prompt for Grok, paste answers) and Grok's show memory |
| `#/search/<q>` | Search titles, summaries, sources |
| `#/account` | Display name, password, "What Grok knows about you", sign out |
