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

**The front door** (`#/`) is a simple phone app with three tabs. The database and backend are unchanged.
- *Episode*: one box takes a link from IG, X or YouTube (it goes on the episode, and Grok is asked to read it)
  or plain words like "a fun fact about Rome" (a job for Grok to go and get). Below it: the rundown in
  running order, guest, fun fact, quote, and the Grok round trip: **Copy brief**, paste it into Grok,
  copy Grok's reply, **Paste reply**. Grok's answers show on the topic or under the Grok card.
- *Ideas*: items not on an episode yet; tap one to put it on the episode.
- *Record*: a dark, large-type read-out that keeps the screen awake.

Links are research requests (`research_requests`) that the brief already sends Grok and the reply already
answers; guest and fun fact are `guest_idea` / `fun_fact` items on the episode. Everything older (feed,
calendar, quote bank, crew board…) is under the menu's **Full prep room** (`#/home`) and opens by its old links.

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
