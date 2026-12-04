import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PostgrestError } from '@supabase/supabase-js';
import { errorText, supabase } from '../supabase';
import { copyText, formatDay, freshness, href, today, useApp, useLoad } from '../lib';
import type { Comment, Episode, GrokApplyReport, ItemCard, ItemType, QuoteCard as Quote, ResearchRequest } from '../types';
import { ApplyGrokReply, buildBrief, parseGrokReply } from '../components/GrokDesk';

/*
 * The front door (#/): one phone screen, four tabs.
 *   Episode:  the episode being prepped. Its flow (the running order), the three things every
 *             episode has (a quote, a fun fact, something from history), notes, and the Grok round trip.
 *   Ideas:    everything not on an episode yet, sorted and filtered; add one to the episode or drop it.
 *   Episodes: every episode; start the next one.
 *   Record:   a dark, large-type read-out of the flow to record from (keeps the screen awake).
 * Same tables as the full prep room: items + item_episodes (ordered with set_running_order),
 * research_requests for Grok's jobs, comments for notes on a segment. History = an item tagged "history".
 */

type Tab = 'episode' | 'ideas' | 'episodes' | 'record';
type Link = { item_id: string; position: number | null; created_at: string };
type Ask = Pick<ResearchRequest, 'id' | 'item_id' | 'episode_id' | 'kind' | 'request' | 'status' | 'response' | 'sources' | 'created_at'>;
type Slot = 'fun_fact' | 'history';

/** What a pasted link asks Grok to do. Grok answers it in the "research" part of its reply. */
const READ_ASK =
  'Open this link and tell us what it actually says: who posted it, the claim, and whether it holds up (check the original source). ' +
  'Then give 2-3 talking points the hosts can argue about.';

const SOURCES: [RegExp, string, string, ItemType][] = [
  [/instagram\.com/i, 'Instagram', 'Instagram post', 'video'],
  [/(^|\.)(x|twitter)\.com/i, 'X', 'X post', 'article'],
  [/youtu\.?be/i, 'YouTube', 'YouTube video', 'video'],
  [/tiktok\.com/i, 'TikTok', 'TikTok video', 'video'],
];

/** "youtu.be/x" or a full link → fields for add_item. null when it isn't a link. */
function fromLink(raw: string) {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!/\.[a-z]{2,}$/i.test(u.hostname)) return null;
  const host = u.hostname.replace(/^(www|m)\./, '');
  const hit = SOURCES.find(([re]) => re.test(host));
  return hit
    ? { url: u.href, source: hit[1], title: hit[2], item_type: hit[3] }
    : { url: u.href, source: host, title: `Article from ${host}`, item_type: 'article' as ItemType };
}

const isHistory = (i: ItemCard) => i.topics.includes('history') && i.item_type !== 'fun_fact' && i.item_type !== 'guest_idea';
const kindOf = (i: ItemCard) =>
  i.item_type === 'fun_fact' ? 'Fun fact' : i.item_type === 'guest_idea' ? 'Guest' : isHistory(i) ? 'History' : 'Topic';
const kindClass = (k: string) => 'sv-kind k-' + k.replace(' ', '').toLowerCase();
const researched = (i: ItemCard) => !!i.summary || i.talking_points.length > 0;
const clip = (t: string, n = 160) => {
  const first = t.trim().split(/(?<=[.!?])\s/)[0];
  return first.length <= n ? first : first.slice(0, n - 1).trimEnd() + '…';
};
const epNumber = (e: Episode) => Number(e.title.match(/\d+/)?.[0] ?? NaN);

/** The episode to open on: the next planned recording, else the newest one still being planned, else the newest. */
function defaultEpisode(eps: Episode[]): string | undefined {
  const now = today();
  const planning = eps.filter((e) => e.status === 'planning');
  return (
    planning.find((e) => e.recording_date && e.recording_date >= now)?.id ??
    planning[planning.length - 1]?.id ??
    eps[eps.length - 1]?.id
  );
}

const none = <T,>(v: T) => Promise.resolve({ data: v, error: null });

export default function Simple() {
  const { episodes, reloadEpisodes, topics: allTopics, profiles } = useApp();
  // Oldest → newest. Undated episodes are the newest (still being planned).
  const eps = useMemo(
    () =>
      [...episodes].sort(
        (a, b) => (a.recording_date ?? '9999').localeCompare(b.recording_date ?? '9999') || a.created_at.localeCompare(b.created_at),
      ),
    [episodes],
  );
  const [epId, setEpId] = useState<string | undefined>(() => defaultEpisode(eps));
  useEffect(() => {
    if (!epId || !eps.some((e) => e.id === epId)) setEpId(defaultEpisode(eps));
  }, [eps, epId]);
  const idx = eps.findIndex((e) => e.id === epId);
  const ep = idx >= 0 ? eps[idx] : undefined;

  const [tab, setTab] = useState<Tab>('episode');
  const [paste, setPaste] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const [toast, setToast] = useState('');
  const [replyBox, setReplyBox] = useState(false);
  const timer = useRef<number>(undefined);
  const page = useRef<HTMLDivElement>(null);
  // A new tab or episode starts at the top.
  useEffect(() => {
    page.current?.scrollTo(0, 0);
  }, [tab, epId]);
  const flash = (msg: string) => {
    setToast(msg);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(''), 2800);
  };

  const id = ep?.id ?? '';
  const attached = useLoad<ItemCard[]>(() => (id ? supabase.from('item_cards').select('*').contains('episode_ids', [id]) : none([])), [id]);
  const links = useLoad<Link[]>(
    () => (id ? supabase.from('item_episodes').select('item_id, position, created_at').eq('episode_id', id) : none([])),
    [id],
  );
  const pool = useLoad<ItemCard[]>(
    () => supabase.from('item_cards').select('*').in('status', ['this_week', 'inbox']).order('created_at', { ascending: false }).limit(300),
    [],
  );
  const quote = useLoad<Quote>(
    () => (ep?.quote_id ? supabase.from('quote_cards').select('*').eq('id', ep.quote_id).maybeSingle<Quote>() : none(null)),
    [ep?.quote_id],
  );
  const itemIds = (attached.data ?? []).map((i) => i.id).sort().join(',');
  // Jobs for Grok on this episode: "read this link" on each segment, and "go find…" asks.
  const asks = useLoad<Ask[]>(
    () =>
      id
        ? supabase
            .from('research_requests')
            .select('id, item_id, episode_id, kind, request, status, response, sources, created_at')
            .or(`episode_id.eq.${id}${itemIds ? `,item_id.in.(${itemIds})` : ''}`)
            .neq('status', 'cancelled')
            .order('created_at')
        : none([]),
    [id, itemIds],
  );
  const notes = useLoad<Comment[]>(
    () => (itemIds ? supabase.from('comments').select('*').in('item_id', itemIds.split(',')).order('created_at') : none([])),
    [itemIds],
  );
  const reload = () => {
    attached.reload();
    links.reload();
    pool.reload();
    asks.reload();
  };

  /** Run a write with the Saved / Saving… indicator; a failure shows as a toast. */
  async function save(op: () => PromiseLike<{ error: PostgrestError | { message: string } | null }>, ok?: string) {
    setSaving((n) => n + 1);
    const { error } = await op();
    setSaving((n) => n - 1);
    if (error) {
      flash(errorText(error));
      return false;
    }
    if (ok) flash(ok);
    return true;
  }
  async function rpc<T>(fn: string, args: Record<string, unknown>) {
    setSaving((n) => n + 1);
    const res = await supabase.rpc(fn, args);
    setSaving((n) => n - 1);
    return res as { data: T | null; error: PostgrestError | null };
  }

  // The flow: saved position first, then when it was attached (same as the show sheet).
  const pos = new Map((links.data ?? []).map((l) => [l.item_id, l]));
  const flow = [...(attached.data ?? [])].sort((a, b) => {
    const pa = pos.get(a.id)?.position;
    const pb = pos.get(b.id)?.position;
    if (pa != null && pb != null) return pa - pb;
    if (pa != null) return -1;
    if (pb != null) return 1;
    return (pos.get(a.id)?.created_at ?? '').localeCompare(pos.get(b.id)?.created_at ?? '');
  });
  const topicsOnly = flow.filter((i) => kindOf(i) === 'Topic');
  const guest = flow.find((i) => i.item_type === 'guest_idea');
  const fact = flow.find((i) => i.item_type === 'fun_fact');
  const history = flow.find(isHistory);
  const q = ep?.quote_id ? quote.data : null;
  const quoteText = q ? `“${q.text.replace(/^[“"]+|[”"]+$/g, '')}”` : '';
  const planning = ep?.status === 'planning';

  const jobFor = new Map<string, Ask>();
  for (const a of asks.data ?? []) if (a.item_id) jobFor.set(a.item_id, a);
  const answer = (i: ItemCard) => {
    const j = jobFor.get(i.id);
    return j?.status === 'done' && j.response ? j : null;
  };
  const isReady = (i: ItemCard) => researched(i) || !!answer(i);
  const usedAnswers = new Set(flow.map((i) => i.summary).filter(Boolean));
  const findAsks = (asks.data ?? []).filter((a) => !a.item_id && !(a.response && usedAnswers.has(a.response)));
  const pending = (asks.data ?? []).filter((a) => a.status === 'open' || a.status === 'in_progress').length;

  const checks = [
    { label: 'Quote', ok: !!q },
    { label: 'Fun fact', ok: !!fact },
    { label: 'History', ok: !!history },
    { label: '3+ topics', ok: topicsOnly.length >= 3 },
    { label: 'Date', ok: !!ep?.recording_date },
  ];

  // ---- writes -------------------------------------------------------------
  const attach = (itemId: string) =>
    save(async () => {
      const r = await supabase.from('item_episodes').insert({ item_id: itemId, episode_id: id });
      if (!r.error) await supabase.from('items').update({ status: 'this_week' }).eq('id', itemId).eq('status', 'inbox');
      return r;
    });

  /** Ask Grok to read a link that's in the prep room (answered through the brief → reply round trip). */
  const askToRead = (item: { id: string }, episodeId: string | null) =>
    save(() => supabase.from('research_requests').insert({ kind: 'deep_research', item_id: item.id, episode_id: episodeId, request: READ_ASK }));
  const askGrok = async (request: string, ok: string) => {
    if (await save(() => supabase.from('research_requests').insert({ kind: 'other', request, episode_id: id || null }), ok)) asks.reload();
  };

  async function add() {
    const text = paste.trim();
    if (!text) return flash('Paste a link or type what Grok should find');
    const f = fromLink(text);
    const toEpisode = tab === 'episode' && !!ep;
    if (!f) {
      // Not a link: a job for Grok ("find a fun fact about…", "stats on…").
      setPaste('');
      return askGrok(text, toEpisode ? 'Sent to Grok. Copy the brief when you’re ready.' : 'Sent to Grok.');
    }
    const res = await rpc<string>('add_item', { ...f, status: toEpisode ? 'this_week' : 'inbox' });
    let itemId = res.data;
    const isNew = !res.error;
    if (res.error) {
      // Already saved: its id is in the error details. Put that one on the episode instead.
      const existing = res.error.code === '23505' && /^[0-9a-f-]{36}$/.test(res.error.details ?? '') ? res.error.details : null;
      if (!existing) return flash(errorText(res.error));
      if (!toEpisode) return flash('Already in Ideas');
      if (pos.has(existing)) return flash('Already on this episode');
      itemId = existing;
    }
    setPaste('');
    if (toEpisode && itemId && !(await attach(itemId))) return reload();
    if (isNew && itemId) await askToRead({ id: itemId }, toEpisode ? id : null);
    reload();
    flash(toEpisode ? `Added to ${ep!.title}. Grok will read it.` : 'Saved to Ideas. Grok will read it.');
  }

  async function move(i: number, to: number) {
    if (to < 0 || to >= flow.length || to === i) return;
    const next = [...flow];
    const [it] = next.splice(i, 1);
    next.splice(to, 0, it);
    if (await save(() => supabase.rpc('set_running_order', { episode: id, items: next.map((x) => x.id) }))) links.reload();
  }
  async function detach(item: ItemCard, ok = 'Moved to Ideas') {
    if (await save(() => supabase.from('item_episodes').delete().eq('item_id', item.id).eq('episode_id', id), ok)) {
      setOpen(null);
      reload();
    }
  }
  async function addIdea(item: ItemCard) {
    if (!ep) return flash('Start an episode first');
    if (!(await attach(item.id))) return reload();
    // Not read yet and nobody has asked: ask Grok now.
    if (item.url && !researched(item)) {
      const { count } = await supabase.from('research_requests').select('id', { count: 'exact', head: true }).eq('item_id', item.id).neq('status', 'cancelled');
      if (!count) await askToRead(item, id);
    }
    flash(`Added to ${ep.title}`);
    reload();
  }
  async function drop(item: ItemCard) {
    if (await save(() => supabase.from('items').update({ status: 'archived' }).eq('id', item.id), 'Dropped. It won’t come back.')) pool.reload();
  }

  /** Put a fun fact or a piece of history on the episode, from text you typed or Grok's answer. */
  async function fill(slot: Slot, text: string, summary?: string) {
    const v = text.trim();
    if (!v) return false;
    const long = v.length > 160 ? v : null;
    const res = await rpc<string>(
      'add_item',
      slot === 'fun_fact'
        ? { title: clip(v), summary: summary ?? long, item_type: 'fun_fact', status: 'this_week' }
        : { title: clip(v), summary: summary ?? long, item_type: 'note', status: 'this_week', topics: ['history'] },
    );
    if (res.error) {
      flash(errorText(res.error));
      return false;
    }
    const ok = await attach(res.data!);
    reload();
    if (ok) flash(slot === 'fun_fact' ? 'Fun fact added to the flow' : 'History added to the flow');
    return ok;
  }
  async function useAnswer(a: Ask, as: Slot | 'topic') {
    if (!a.response) return;
    if (as !== 'topic') {
      await fill(as, a.response, a.response);
      return;
    }
    const res = await rpc<string>('add_item', { title: clip(a.request, 120), summary: a.response, item_type: 'note', status: 'this_week' });
    if (res.error) return flash(errorText(res.error));
    if (await attach(res.data!)) flash('Added to the flow');
    reload();
  }

  async function updateEp(fields: Partial<Episode>, ok?: string) {
    if (await save(() => supabase.from('episodes').update(fields).eq('id', id), ok)) reloadEpisodes();
  }
  async function newEpisode() {
    const n = Math.max(0, ...eps.map(epNumber).filter((x) => !Number.isNaN(x))) + 1;
    setSaving((s) => s + 1);
    const res = await supabase.from('episodes').insert({ title: `Episode ${n}` }).select('id').single<{ id: string }>();
    setSaving((s) => s - 1);
    if (res.error) return flash(errorText(res.error));
    setEpId(res.data.id);
    setTab('episode');
    reloadEpisodes();
    flash(`Episode ${n} started`);
  }
  async function markRecorded() {
    if (!ep || !confirm(`Mark ${ep.title} as recorded? Everything on it is marked used, so it won’t come back as an idea.`)) return;
    await updateEp({ status: 'recorded' }, `${ep.title} is done`);
    reload();
  }
  async function addNote(item: ItemCard, body: string) {
    if (await save(() => supabase.from('comments').insert({ item_id: item.id, body: body.trim() }))) notes.reload();
  }

  async function copyBrief() {
    if (!ep) return;
    const res = await rpc<unknown>('grok_brief', { episode: id });
    if (res.error) return flash(errorText(res.error));
    const ok = await copyText(buildBrief(res.data, allTopics.map((t) => t.slug)));
    flash(ok ? 'Brief copied. Paste it into Grok.' : 'Couldn’t copy. Try again.');
  }
  /** Read Grok's reply from the clipboard; if the browser won't allow that, show a box to paste into. */
  async function pasteReply() {
    let reply: unknown;
    try {
      reply = parseGrokReply(await navigator.clipboard.readText());
    } catch {
      return setReplyBox(true);
    }
    const res = await rpc<GrokApplyReport>('apply_grok_reply', { reply, episode: id });
    if (res.error) return flash(errorText(res.error));
    const r = res.data!;
    flash(r.failed ? `Saved ${r.saved}. ${r.failed} couldn’t be saved.` : r.saved ? `Grok’s notes saved (${r.saved})` : 'Nothing in that reply to save');
    reloadEpisodes();
    reload();
  }

  // Recording: keep the screen awake while the Record tab is open.
  useEffect(() => {
    if (tab !== 'record') return;
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => void lock?.release().catch(() => {});
  }, [tab]);

  const rec = tab === 'record';
  const loadError = attached.error || links.error || pool.error || asks.error;
  const who = (c: Comment) => (c.author_id ? profiles.get(c.author_id)?.display_name : null) ?? 'Producer';
  const topicHint = topicsOnly.map((t) => t.title).slice(0, 6).join('; ');

  return (
    <div ref={page} className={'sv' + (rec ? ' sv-dark' : '')}>
      {!rec && (
        <header className="sv-head">
          <div className="sv-row">
            <span className="sv-brand">True Adam</span>
            <span className="sv-row sv-gap">
              <span className="sv-saved" role="status">
                <span className={'sv-dot ' + (saving ? 'wait' : 'ok')} aria-hidden="true" />
                {saving ? 'Saving…' : 'Saved'}
              </span>
              <Menu />
            </span>
          </div>

          {tab === 'episode' && ep && (
            <div className="sv-row sv-ep">
              <div className="sv-grow">
                <label className="sv-date">
                  <span className="sr-only">Recording date</span>
                  <span aria-hidden="true">
                    {!planning && <b className="sv-badge">Recorded</b>}
                    {ep.recording_date
                      ? `${new Date(ep.recording_date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' })} · ${formatDay(ep.recording_date)}`
                      : 'Set the recording date'}
                  </span>
                  <input type="date" value={ep.recording_date ?? ''} onChange={(e) => updateEp({ recording_date: e.target.value || null })} />
                </label>
                <TitleInput key={ep.id + ep.title} value={ep.title} onCommit={(title) => updateEp({ title })} />
              </div>
              <button className="sv-round" aria-label="Older episode" disabled={idx <= 0} onClick={() => { setEpId(eps[idx - 1].id); setOpen(null); }}>
                <Chevron d="M15 6l-6 6 6 6" />
              </button>
              <button className="sv-round" aria-label="Newer episode" disabled={idx >= eps.length - 1} onClick={() => { setEpId(eps[idx + 1].id); setOpen(null); }}>
                <Chevron d="M9 6l6 6-6 6" />
              </button>
            </div>
          )}
          {(tab !== 'episode' || !ep) && (
            <div>
              <div className="sv-date">
                {tab === 'ideas' ? `Not on an episode yet${ep && planning ? ` · tap one to add it to ${ep.title}` : ''}` : tab === 'episodes' ? 'Every show' : 'No episodes yet'}
              </div>
              <h1>{tab === 'ideas' ? 'Ideas' : 'Episodes'}</h1>
            </div>
          )}

          {(tab === 'episode' || tab === 'ideas') && (
            <form className="sv-paste" onSubmit={(e) => { e.preventDefault(); add(); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
                <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              </svg>
              <label htmlFor="sv-paste" className="sr-only">Paste a link, or type what Grok should find</label>
              <input
                id="sv-paste"
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="send"
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder="Paste a link, or ask Grok to find…"
              />
              <button type="submit">Add</button>
            </form>
          )}
        </header>
      )}

      {loadError && !rec && <p className="sv-error">{loadError}</p>}

      {tab === 'episode' && !ep && (
        <main className="sv-main">
          <p className="sv-muted">Nothing planned yet.</p>
          <button className="sv-primary sv-fit" onClick={newEpisode}>Start the next episode</button>
        </main>
      )}

      {tab === 'episode' && ep && (
        <main className="sv-main">
          {!planning && (
            <p className="sv-banner">
              This episode is done. <button className="sv-linkbtn" onClick={() => setTab('episodes')}>See all episodes</button>
            </p>
          )}
          <div className="sv-chips">
            {checks.map((c) => (
              <span key={c.label} className={'sv-chip' + (c.ok ? ' done' : '')}>
                <span className={'sv-dot ' + (c.ok ? 'ok' : 'wait')} aria-hidden="true" />
                <span className="sr-only">{c.ok ? 'Done: ' : 'Missing: '}</span>
                {c.label}
              </span>
            ))}
          </div>

          {/* ---- The flow: the running order, quote first or last ---- */}
          <section className="sv-section">
            <div className="sv-section-head">
              <h2>Flow</h2>
              <span>{flow.length} {flow.length === 1 ? 'segment' : 'segments'}</span>
            </div>
            <p className="sv-hint sv-pad">The order you’ll record in. Use the arrows to move a segment; tap it for notes and Grok’s research.</p>
            {q && ep.quote_role === 'opener' && <QuoteRow text={quoteText} author={q.author} label="Open with" />}
            {attached.loading && !attached.data && <p className="sv-muted">Loading…</p>}
            {attached.data && flow.length === 0 && <p className="sv-muted sv-pad">Nothing yet. Paste a link above, or add one from Ideas.</p>}
            {flow.map((t, i) => {
              const isOpen = open === t.id;
              const ready = isReady(t);
              const job = jobFor.get(t.id);
              const got = answer(t);
              const kind = kindOf(t);
              const itemNotes = (notes.data ?? []).filter((c) => c.item_id === t.id);
              const status = kind !== 'Topic' ? null : ready ? 'Researched' : job && job.status !== 'done' ? 'Waiting for Grok' : 'Not sent to Grok';
              return (
                <div key={t.id} className={'sv-seg' + (isOpen ? ' open' : '')}>
                  <div className="sv-seg-row">
                    <button className="sv-seg-main" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
                      <span className="sv-n">{String(i + 1).padStart(2, '0')}</span>
                      <span className="sv-grow">
                        {kind !== 'Topic' && <span className={kindClass(kind)}>{kind}</span>}
                        <span className="sv-title">{t.item_type === 'guest_idea' ? t.guest_name ?? t.title : t.title}</span>
                        <span className="sv-meta">
                          {t.source && <b>{t.source}</b>}
                          {t.source && status && '·'}
                          {status && <span className={'sv-dot ' + (ready ? 'ok' : 'wait')} aria-hidden="true" />}
                          {status}
                          {itemNotes.length > 0 && <span>· {itemNotes.length} {itemNotes.length === 1 ? 'note' : 'notes'}</span>}
                        </span>
                      </span>
                    </button>
                    <span className="sv-arrows">
                      <button aria-label={`Move ${t.title} up`} disabled={i === 0} onClick={() => move(i, i - 1)}><Chevron d="M6 15l6-6 6 6" size={16} /></button>
                      <button aria-label={`Move ${t.title} down`} disabled={i === flow.length - 1} onClick={() => move(i, i + 1)}><Chevron d="M6 9l6 6 6-6" size={16} /></button>
                    </span>
                  </div>
                  {isOpen && (
                    <div className="sv-seg-body">
                      {t.summary ? <p>{t.summary}</p> : got ? <p className="sv-pre">{got.response}</p> : kind === 'Topic' ? (
                        <p className="sv-soft">{job ? 'Grok hasn’t read it yet. Copy the brief, paste it into Grok, then paste the reply.' : 'Grok hasn’t been asked to read this one.'}</p>
                      ) : null}
                      {got && !t.summary && got.sources.length > 0 && <Sources urls={got.sources} />}
                      {t.talking_points.map((p) => (
                        <div key={p} className="sv-point"><span aria-hidden="true">—</span><span>{p}</span></div>
                      ))}
                      {t.url && <a className="sv-link sv-small-text" href={t.url} target="_blank" rel="noopener noreferrer">Open the link</a>}
                      <div className="sv-notes">
                        {itemNotes.map((c) => (
                          <p key={c.id} className="sv-note"><b>{who(c)}</b> {c.body}</p>
                        ))}
                        <NoteInput onAdd={(body) => addNote(t, body)} />
                      </div>
                      <div className="sv-actions">
                        {i > 0 && <button className="sv-pill" onClick={() => move(i, 0)}>Move to top</button>}
                        {kind === 'Topic' && !ready && !job && t.url && (
                          <button className="sv-pill" onClick={async () => { await askToRead(t, id); asks.reload(); }}>Ask Grok to read it</button>
                        )}
                        <button className="sv-pill" onClick={() => detach(t, kind === 'Topic' ? 'Moved to Ideas' : 'Taken off the episode')}>
                          {kind === 'Topic' ? 'Back to Ideas' : 'Remove'}
                        </button>
                        <a className="sv-pill" href={href('i', t.id)}>Full page</a>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {q && ep.quote_role === 'closer' && <QuoteRow text={quoteText} author={q.author} label="Close with" />}
          </section>

          {/* ---- The three every episode has ---- */}
          <section className="sv-section sv-cards">
            <div className="sv-section-head"><h2>Every episode has</h2></div>
            <QuoteCard
              q={q}
              text={quoteText}
              role={ep.quote_role}
              onRole={(quote_role) => updateEp({ quote_role })}
              onSwap={async () => {
                const r = await rpc('swap_quote', { episode_id: id });
                if (r.error) flash(errorText(r.error));
                reloadEpisodes();
              }}
              onWrite={async (text, author) => {
                const r = await rpc('add_quote', { quote: text, author, episode_id: id, role: ep.quote_role });
                if (r.error) {
                  flash(errorText(r.error));
                  return false;
                }
                reloadEpisodes();
                return true;
              }}
            />
            <SlotCard
              title="Fun fact"
              item={fact}
              placeholder="Type a fun fact"
              onSave={(v) => fill('fun_fact', v)}
              onRemove={() => fact && detach(fact, 'Fun fact removed')}
              onAsk={() => askGrok(
                `Find one surprising, true fun fact for ${ep.title}${topicHint ? `, ideally tied to its topics (${topicHint})` : ''}. Check it against a reliable source and give it in one or two sentences.`,
                'Asked Grok for a fun fact',
              )}
            />
            <SlotCard
              title="History"
              item={history}
              placeholder="A moment from history to bring up"
              onSave={(v) => fill('history', v)}
              onRemove={() => history && detach(history, 'History removed')}
              onAsk={() => askGrok(
                `Find one moment or story from history that fits ${ep.title}${topicHint ? ` and its topics (${topicHint})` : ''}: what happened, when, and why it matters for the conversation. Check it against a reliable source. Keep it to 3-4 sentences.`,
                'Asked Grok for some history',
              )}
            />
          </section>

          <section className="sv-section sv-details">
            <h2>Notes</h2>
            <NotesBox key={ep.id} value={ep.notes ?? ''} onCommit={(v) => updateEp({ notes: v.trim() || null })} />
            <Field key={`g-${id}-${guest?.id}`} label="Guest (optional)" placeholder="No guest" value={guest ? guest.guest_name ?? guest.title : ''} onCommit={async (v) => {
              if (v === (guest ? guest.guest_name ?? guest.title : '')) return;
              if (!v && guest) return detach(guest, 'Guest removed');
              if (guest) {
                await save(() => supabase.from('items').update({ guest_name: v, title: `Guest: ${v}` }).eq('id', guest.id));
                return reload();
              }
              const r = await rpc<string>('add_item', { title: `Guest: ${v}`, guest_name: v, item_type: 'guest_idea', status: 'this_week' });
              if (r.error) return flash(errorText(r.error));
              await attach(r.data!);
              reload();
            }} />
          </section>

          <section className="sv-grok">
            <div className="sv-section-head">
              <span className="sv-grok-name">Grok</span>
              <span>{pending ? `${pending} waiting` : 'Nothing waiting'}</span>
            </div>
            {findAsks.length > 0 && (
              <ul className="sv-asks">
                {findAsks.map((a) => (
                  <li key={a.id}>
                    <span className="sv-meta">
                      <span className={'sv-dot ' + (a.status === 'done' ? 'ok' : 'wait')} aria-hidden="true" />
                      {a.status === 'done' ? 'Answered' : 'Waiting'}
                    </span>
                    <span className="sv-title">{a.request}</span>
                    {a.response && <p className="sv-pre">{a.response}</p>}
                    {a.sources.length > 0 && <Sources urls={a.sources} />}
                    {a.response && (
                      <div className="sv-actions">
                        <button className="sv-pill" onClick={() => useAnswer(a, 'topic')}>Add to flow</button>
                        <button className="sv-pill" onClick={() => useAnswer(a, 'fun_fact')}>Use as fun fact</button>
                        <button className="sv-pill" onClick={() => useAnswer(a, 'history')}>Use as history</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="sv-hint">
              {pending
                ? 'Copy the brief, paste it into Grok, then copy Grok’s whole reply and tap Paste reply.'
                : 'Type anything in the box at the top, like “stats on young men and church”, and Grok goes and gets it.'}
            </p>
            <div className="sv-grid2">
              <button className="sv-secondary" onClick={copyBrief}>Copy brief</button>
              <button className="sv-primary" onClick={pasteReply}>Paste reply</button>
            </div>
            {replyBox && (
              <ApplyGrokReply episodeId={id} placeholder="Your browser blocked reading the clipboard. Paste Grok’s whole reply here." onApplied={reload} />
            )}
          </section>

          <div className="sv-actions sv-end">
            <a className="sv-pill" href={href('show', id)}>Printable show sheet</a>
            {planning && <button className="sv-pill" onClick={markRecorded}>Mark as recorded</button>}
          </div>
        </main>
      )}

      {tab === 'ideas' && <Ideas pool={pool.data} loading={pool.loading} epTitle={ep && planning ? ep.title : undefined} onAdd={addIdea} onDrop={drop} />}

      {tab === 'episodes' && (
        <main className="sv-main sv-list">
          <button className="sv-primary sv-fit sv-mb" onClick={newEpisode}>Start the next episode</button>
          {[...eps].reverse().map((e) => (
            <button key={e.id} className="sv-idea" onClick={() => { setEpId(e.id); setOpen(null); setTab('episode'); }}>
              <span className="sv-grow">
                <span className="sv-title">{e.title}</span>
                <span className="sv-meta">{e.recording_date ? formatDay(e.recording_date) : 'No date yet'}</span>
              </span>
              <span className={'sv-status ' + e.status}>{e.status === 'planning' ? 'Prepping' : e.status === 'recorded' ? 'Recorded' : 'Published'}</span>
            </button>
          ))}
        </main>
      )}

      {rec && (
        <main className="sv-main sv-record">
          <div className="sv-row">
            <span className="sv-live"><span className="sv-dot rec" aria-hidden="true" />Recording · {ep?.title ?? 'No episode'}</span>
            <button className="sv-done" onClick={() => setTab('episode')}>Done</button>
          </div>
          {q && ep?.quote_role === 'opener' && <RecQuote text={quoteText} author={q.author} />}
          {flow.map((t, i) => {
            const got = answer(t);
            const kind = kindOf(t);
            return (
              <div key={t.id} className="sv-rec-item">
                <div className="sv-rec-meta">{String(i + 1).padStart(2, '0')} · {kind}{t.source ? ` · ${t.source}` : ''}</div>
                <div className="sv-rec-title">{t.item_type === 'guest_idea' ? t.guest_name ?? t.title : t.title}</div>
                {kind !== 'Topic' && t.summary && <div className="sv-rec-point">{t.summary}</div>}
                {t.talking_points.map((p) => <div key={p} className="sv-rec-point">{p}</div>)}
                {kind === 'Topic' && t.talking_points.length === 0 && !t.summary && got && <div className="sv-rec-point sv-pre">{got.response}</div>}
              </div>
            );
          })}
          {q && ep?.quote_role === 'closer' && <RecQuote text={quoteText} author={q.author} />}
          {flow.length === 0 && <p className="sv-rec-point">Nothing on this episode yet.</p>}
        </main>
      )}

      {toast && <div className="sv-toast" role="status">{toast}</div>}

      <nav className="sv-nav" aria-label="Main">
        <div className="sv-tabs">
          {(['episode', 'ideas', 'episodes', 'record'] as Tab[]).map((k) => (
            <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>
              {{ episode: 'Episode', ideas: 'Ideas', episodes: 'Episodes', record: 'Record' }[k]}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ideas: everything not on an episode yet
// ---------------------------------------------------------------------------
const FILTERS: { key: string; label: string; test: (i: ItemCard) => boolean }[] = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'week', label: 'This week', test: (i) => i.status === 'this_week' },
  { key: 'topic', label: 'Topics', test: (i) => kindOf(i) === 'Topic' },
  { key: 'history', label: 'History', test: isHistory },
  { key: 'fact', label: 'Fun facts', test: (i) => i.item_type === 'fun_fact' },
  { key: 'guest', label: 'Guests', test: (i) => i.item_type === 'guest_idea' },
];

function Ideas({ pool, loading, epTitle, onAdd, onDrop }: {
  pool: ItemCard[] | null; loading: boolean; epTitle?: string;
  onAdd: (i: ItemCard) => void; onDrop: (i: ItemCard) => void;
}) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  // Not on any episode. Nominated for this week first, then the most starred, then the newest.
  const ideas = (pool ?? [])
    .filter((i) => i.episode_ids.length === 0)
    .sort((a, b) =>
      (a.status === 'this_week' ? 0 : 1) - (b.status === 'this_week' ? 0 : 1) ||
      b.highlight_count - a.highlight_count ||
      b.created_at.localeCompare(a.created_at));
  const s = search.trim().toLowerCase();
  const f = FILTERS.find((x) => x.key === filter) ?? FILTERS[0];
  const shown = ideas.filter((i) => f.test(i) && (!s || `${i.title} ${i.source ?? ''} ${i.summary ?? ''}`.toLowerCase().includes(s)));

  return (
    <main className="sv-main sv-list">
      <div className="sv-filters">
        {FILTERS.map((x) => {
          const n = ideas.filter(x.test).length;
          if (!n && x.key !== 'all' && x.key !== filter) return null;
          return (
            <button key={x.key} aria-pressed={filter === x.key} className={'sv-chip sv-chip-btn' + (filter === x.key ? ' on' : '')} onClick={() => setFilter(x.key)}>
              {x.label} <span className="sv-count">{n}</span>
            </button>
          );
        })}
      </div>
      <label className="sr-only" htmlFor="sv-search">Search ideas</label>
      <input id="sv-search" className="sv-search" type="search" placeholder="Search ideas" value={search} onChange={(e) => setSearch(e.target.value)} />

      {shown.map((i) => {
        const isOpen = open === i.id;
        const kind = kindOf(i);
        const tag = kind !== 'Topic' ? kind : i.status === 'this_week' ? 'This week' : null;
        return (
          <div key={i.id} className={'sv-seg' + (isOpen ? ' open' : '')}>
            <button className="sv-idea" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i.id)}>
              <span className="sv-grow">
                {tag && <span className={kindClass(tag)}>{tag}</span>}
                <span className="sv-title">{i.title}</span>
                <span className="sv-meta">
                  {i.source && <b>{i.source}</b>}
                  {i.source && '·'}
                  <span>{i.added_by_name}</span>·<span>{freshness(i.created_at)}</span>
                  {i.highlight_count > 0 && <span>· ★ {i.highlight_count}</span>}
                </span>
              </span>
              <Chevron d={isOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} size={16} />
            </button>
            {isOpen && (
              <div className="sv-seg-body sv-flush">
                {i.summary ? <p>{i.summary}</p> : <p className="sv-soft">No summary yet. Add it to the episode and Grok will read it.</p>}
                {i.guest_name && <p><b>{i.guest_name}</b>{i.why_them ? ` · ${i.why_them}` : ''}</p>}
                {i.talking_points.map((p) => (
                  <div key={p} className="sv-point"><span aria-hidden="true">—</span><span>{p}</span></div>
                ))}
                {i.url && <a className="sv-link sv-small-text" href={i.url} target="_blank" rel="noopener noreferrer">Open the link</a>}
                <div className="sv-actions">
                  {epTitle && <button className="sv-pill sv-pill-dark" onClick={() => { setOpen(null); onAdd(i); }}>Add to {epTitle}</button>}
                  <button className="sv-pill" onClick={() => { setOpen(null); onDrop(i); }}>Not for us</button>
                  <a className="sv-pill" href={href('i', i.id)}>Full page</a>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {pool && shown.length === 0 && (
        <p className="sv-muted sv-pad">{s ? 'Nothing matches that search.' : 'Nothing waiting. Paste a link above.'}</p>
      )}
      {loading && !pool && <p className="sv-muted">Loading…</p>}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------
function QuoteRow({ text, author, label }: { text: string; author: string; label: string }) {
  return (
    <div className="sv-seg sv-quote-row">
      <span className="sv-kind k-quote">{label}</span>
      <p className="sv-quote">{text}</p>
      <span className="sv-meta">{author}</span>
    </div>
  );
}

function RecQuote({ text, author }: { text: string; author: string }) {
  return (
    <div>
      <p className="sv-rec-quote">{text}</p>
      <div className="sv-rec-meta">— {author}</div>
    </div>
  );
}

function QuoteCard({ q, text, role, onRole, onSwap, onWrite }: {
  q: Quote | null; text: string; role: 'opener' | 'closer';
  onRole: (r: 'opener' | 'closer') => void; onSwap: () => void; onWrite: (text: string, author: string) => Promise<boolean>;
}) {
  const [writing, setWriting] = useState(false);
  const [t, setT] = useState('');
  const [a, setA] = useState('');
  return (
    <div className="sv-card">
      <div className="sv-card-head">
        <span className="sv-kind k-quote">Quote</span>
        <div className="sv-seg-toggle" role="radiogroup" aria-label="Where the quote goes">
          {(['opener', 'closer'] as const).map((r) => (
            <button key={r} role="radio" aria-checked={role === r} className={role === r ? 'on' : ''} onClick={() => onRole(r)}>
              {r === 'opener' ? 'Open' : 'Close'}
            </button>
          ))}
        </div>
      </div>
      {q ? (
        <>
          <p className="sv-quote">{text}</p>
          <span className="sv-meta">{q.author}{q.source ? ` · ${q.source}` : ''}</span>
        </>
      ) : (
        <p className="sv-soft">No quote yet. A motivational or deep one sets the tone.</p>
      )}
      {writing ? (
        <form className="sv-form" onSubmit={async (e) => { e.preventDefault(); if (await onWrite(t, a)) { setWriting(false); setT(''); setA(''); } }}>
          <label className="sv-field"><span>Quote</span><textarea rows={3} value={t} onChange={(e) => setT(e.target.value)} required /></label>
          <label className="sv-field"><span>Who said it</span><input value={a} onChange={(e) => setA(e.target.value)} required /></label>
          <div className="sv-actions">
            <button className="sv-pill sv-pill-dark" type="submit">Use this quote</button>
            <button className="sv-pill" type="button" onClick={() => setWriting(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="sv-actions">
          <button className="sv-pill" onClick={onSwap}>{q ? 'Another quote' : 'Pick one for me'}</button>
          <button className="sv-pill" onClick={() => setWriting(true)}>Write our own</button>
          <a className="sv-pill" href={href('quotes')}>Quote bank</a>
        </div>
      )}
    </div>
  );
}

function SlotCard({ title, item, placeholder, onSave, onRemove, onAsk }: {
  title: string; item?: ItemCard; placeholder: string;
  onSave: (v: string) => Promise<boolean>; onRemove: () => void; onAsk: () => void;
}) {
  const [v, setV] = useState('');
  const fieldId = useId();
  return (
    <div className="sv-card">
      <div className="sv-card-head">
        <span className={kindClass(title)}>{title}</span>
        {item && <span className="sv-meta"><span className="sv-dot ok" aria-hidden="true" />In the flow</span>}
      </div>
      {item ? (
        <>
          <p className="sv-card-text">{item.title}</p>
          {item.summary && item.summary !== item.title && <p className="sv-soft">{item.summary}</p>}
          <div className="sv-actions"><button className="sv-pill" onClick={onRemove}>Replace</button></div>
        </>
      ) : (
        <form className="sv-form" onSubmit={async (e) => { e.preventDefault(); if (await onSave(v)) setV(''); }}>
          <label className="sr-only" htmlFor={fieldId}>{title}</label>
          <textarea id={fieldId} rows={2} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} />
          <div className="sv-actions">
            <button className="sv-pill sv-pill-dark" type="submit" disabled={!v.trim()}>Add</button>
            <button className="sv-pill" type="button" onClick={onAsk}>Ask Grok for one</button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Sign out, account, and the full prep room (every older page still lives there). */
function Menu() {
  const [open, setOpen] = useState(false);
  return (
    <div className="sv-menu">
      <button className="sv-round sv-small" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      {open && (
        <div className="sv-menu-list" onClick={() => setOpen(false)}>
          <a href={href('home')}>Full prep room</a>
          <a href={href('episodes')}>Calendar</a>
          <a href={href('research')}>Everything Grok has done</a>
          <a href={href('account')}>Account</a>
          <button onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      )}
    </div>
  );
}

function Sources({ urls }: { urls: string[] }) {
  return (
    <div className="sv-sources">
      {urls.slice(0, 5).map((u) => {
        let host = u;
        try {
          host = new URL(u).hostname.replace(/^www\./, '');
        } catch {
          /* show it as given */
        }
        return <a key={u} href={u} target="_blank" rel="noopener noreferrer">{host}</a>;
      })}
    </div>
  );
}

function TitleInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <>
      <label className="sr-only" htmlFor="sv-title">Episode title</label>
      <input
        id="sv-title"
        className="sv-h1"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => (v.trim() && v.trim() !== value ? onCommit(v.trim()) : setV(value))}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </>
  );
}

function NotesBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <label className="sv-field">
      <span>The theme, run of show, reminders. Saves when you tap away.</span>
      <textarea
        rows={Math.min(14, Math.max(4, v.split('\n').length + 1))}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onCommit(v)}
        placeholder="What’s this episode about?"
      />
    </label>
  );
}

function NoteInput({ onAdd }: { onAdd: (body: string) => Promise<void> }) {
  const [v, setV] = useState('');
  const fieldId = useId();
  return (
    <form className="sv-note-form" onSubmit={async (e) => { e.preventDefault(); if (!v.trim()) return; await onAdd(v); setV(''); }}>
      <label className="sr-only" htmlFor={fieldId}>Add a note</label>
      <input id={fieldId} value={v} onChange={(e) => setV(e.target.value)} placeholder="Add a note: an angle, a question, who leads" />
      <button type="submit" disabled={!v.trim()}>Add</button>
    </form>
  );
}

/** A text field that saves when you leave it or press return. */
function Field({ label, placeholder, value, onCommit }: { label: string; placeholder: string; value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <label className="sv-field">
      <span>{label}</span>
      <input value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => onCommit(v.trim())} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
    </label>
  );
}

function Chevron({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
