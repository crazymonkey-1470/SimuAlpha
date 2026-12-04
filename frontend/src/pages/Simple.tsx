import { useEffect, useMemo, useRef, useState } from 'react';
import type { PostgrestError } from '@supabase/supabase-js';
import { errorText, supabase } from '../supabase';
import { copyText, formatDay, href, today, useApp, useLoad } from '../lib';
import type { Episode, GrokApplyReport, ItemCard, ItemType, QuoteCard as Quote, ResearchRequest } from '../types';
import { ApplyGrokReply, buildBrief, parseGrokReply } from '../components/GrokDesk';

/*
 * The simplified episode app (#/simple): one phone screen, three tabs.
 *   Episode: paste a link, the rundown, guest / fun fact / quote, and the Grok round trip.
 *   Ideas:   items not on any episode yet; tap one to add it to the episode.
 *   Record:  a dark, large-type read-out to record from (keeps the screen awake).
 * Same data as the full prep room: items + item_episodes, ordered with set_running_order.
 */

type Tab = 'episode' | 'ideas' | 'record';
type Link = { item_id: string; position: number | null; created_at: string };
type Ask = Pick<ResearchRequest, 'id' | 'item_id' | 'episode_id' | 'kind' | 'request' | 'status' | 'response' | 'sources' | 'created_at'>;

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
  if (!text) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!u.hostname.includes('.')) return null;
  const host = u.hostname.replace(/^(www|m)\./, '');
  const hit = SOURCES.find(([re]) => re.test(host));
  return hit
    ? { url: u.href, source: hit[1], title: hit[2], item_type: hit[3] }
    : { url: u.href, source: host, title: `Article from ${host}`, item_type: 'article' as ItemType };
}

const isTopic = (i: ItemCard) => i.item_type !== 'fun_fact' && i.item_type !== 'guest_idea';
const researched = (i: ItemCard) => !!i.summary || i.talking_points.length > 0;

/** The episode to open on: the next planned recording, else the latest planned one, else the newest. */
function defaultEpisode(eps: Episode[]): string | undefined {
  const now = today();
  const planning = eps.filter((e) => e.status === 'planning');
  return (
    planning.find((e) => e.recording_date && e.recording_date >= now)?.id ??
    planning[planning.length - 1]?.id ??
    eps[eps.length - 1]?.id
  );
}

export default function Simple() {
  const { episodes, reloadEpisodes, topics: allTopics } = useApp();
  // Oldest → newest. Undated episodes are the newest (still being planned).
  const eps = useMemo(
    () => [...episodes].sort((a, b) => (a.recording_date ?? '9999').localeCompare(b.recording_date ?? '9999') || a.created_at.localeCompare(b.created_at)),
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
  const flash = (msg: string) => {
    setToast(msg);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(''), 2600);
  };

  const id = ep?.id ?? '';
  const attached = useLoad<ItemCard[]>(
    () => (id ? supabase.from('item_cards').select('*').contains('episode_ids', [id]) : Promise.resolve({ data: [], error: null })),
    [id],
  );
  const links = useLoad<Link[]>(
    () => (id ? supabase.from('item_episodes').select('item_id, position, created_at').eq('episode_id', id) : Promise.resolve({ data: [], error: null })),
    [id],
  );
  const pool = useLoad<ItemCard[]>(
    () => supabase.from('item_cards').select('*').in('status', ['this_week', 'inbox']).order('created_at', { ascending: false }).limit(150),
    [],
  );
  const quote = useLoad<Quote>(
    () =>
      ep?.quote_id
        ? supabase.from('quote_cards').select('*').eq('id', ep.quote_id).maybeSingle<Quote>()
        : Promise.resolve({ data: null, error: null }),
    [ep?.quote_id],
  );
  // Jobs for Grok on this episode: "read this link" on each topic, and "go find…" asks.
  const itemIds = (attached.data ?? []).map((i) => i.id).sort().join(',');
  const asks = useLoad<Ask[]>(
    () =>
      id
        ? supabase
            .from('research_requests')
            .select('id, item_id, episode_id, kind, request, status, response, sources, created_at')
            .or(`episode_id.eq.${id}${itemIds ? `,item_id.in.(${itemIds})` : ''}`)
            .neq('status', 'cancelled')
            .order('created_at')
        : Promise.resolve({ data: [], error: null }),
    [id, itemIds],
  );
  const reload = () => {
    attached.reload();
    links.reload();
    pool.reload();
    asks.reload();
  };

  /** Run writes with the Saved / Saving… indicator; a failure shows as a toast. */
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

  // Running order: the saved position first, then when it was attached (same as the show sheet).
  const pos = new Map((links.data ?? []).map((l) => [l.item_id, l]));
  const ordered = [...(attached.data ?? [])].sort((a, b) => {
    const pa = pos.get(a.id)?.position;
    const pb = pos.get(b.id)?.position;
    if (pa != null && pb != null) return pa - pb;
    if (pa != null) return -1;
    if (pb != null) return 1;
    return (pos.get(a.id)?.created_at ?? '').localeCompare(pos.get(b.id)?.created_at ?? '');
  });
  const rundown = ordered.filter(isTopic);
  const guest = ordered.find((i) => i.item_type === 'guest_idea');
  const fact = ordered.find((i) => i.item_type === 'fun_fact');
  // Latest job per item; a topic counts as researched once it has a summary or Grok has answered.
  const jobFor = new Map<string, Ask>();
  for (const a of asks.data ?? []) if (a.item_id) jobFor.set(a.item_id, a);
  const answer = (i: ItemCard) => {
    const j = jobFor.get(i.id);
    return j?.status === 'done' && j.response ? j : null;
  };
  const isReady = (i: ItemCard) => researched(i) || !!answer(i);
  const findAsks = (asks.data ?? []).filter((a) => !a.item_id);
  const pending = (asks.data ?? []).filter((a) => a.status === 'open' || a.status === 'in_progress').length;
  const ideas = (pool.data ?? []).filter((i) => i.episode_ids.length === 0);
  const q = ep?.quote_id ? quote.data : null;
  const quoteText = q ? `“${q.text.replace(/^[“"]+|[”"]+$/g, '')}” — ${q.author}` : '';

  const checks = [
    { label: 'Date', ok: !!ep?.recording_date },
    { label: 'Guest', ok: !!guest },
    { label: 'Fun fact', ok: !!fact },
    { label: '3+ topics', ok: rundown.length >= 3 },
  ];

  const attach = (itemId: string) =>
    save(async () => {
      const r = await supabase.from('item_episodes').insert({ item_id: itemId, episode_id: id });
      if (!r.error) await supabase.from('items').update({ status: 'this_week' }).eq('id', itemId).in('status', ['inbox']);
      return r;
    });

  /** Ask Grok to read a link that's in the prep room (answered through the brief → reply round trip). */
  const askToRead = (item: { id: string }, episodeId: string | null) =>
    save(() => supabase.from('research_requests').insert({ kind: 'deep_research', item_id: item.id, episode_id: episodeId, request: READ_ASK }));

  async function add() {
    const text = paste.trim();
    if (!text) return flash('Paste a link or type what Grok should find');
    const f = fromLink(text);
    const toEpisode = tab === 'episode' && !!ep;
    if (!f) {
      // Not a link: a job for Grok ("find a fun fact about…", "stats on…").
      if (!(await save(() => supabase.from('research_requests').insert({ kind: 'other', request: text, episode_id: toEpisode ? id : null })))) return;
      setPaste('');
      asks.reload();
      return flash('Sent to Grok. Copy the brief when you’re ready.');
    }
    setSaving((n) => n + 1);
    const res = await supabase.rpc('add_item', { ...f, status: toEpisode ? 'this_week' : 'inbox' });
    setSaving((n) => n - 1);
    let itemId = res.data as string | null;
    const isNew = !res.error;
    if (res.error) {
      // Already saved: its id is in the error details. Put that one on the episode instead.
      const existing = res.error.code === '23505' && /^[0-9a-f-]{36}$/.test(res.error.details ?? '') ? res.error.details : null;
      if (!existing) return flash(errorText(res.error));
      if (!toEpisode) return flash('Already saved');
      if (pos.has(existing)) return flash('Already on this episode');
      itemId = existing;
    }
    setPaste('');
    if (toEpisode && itemId && !(await attach(itemId))) return reload();
    if (isNew && itemId) await askToRead({ id: itemId }, toEpisode ? id : null);
    reload();
    flash(toEpisode ? `Added to ${ep!.title}. Grok will read it.` : 'Saved to Ideas. Grok will read it.');
  }

  const setOrder = (items: ItemCard[]) => save(() => supabase.rpc('set_running_order', { episode: id, items: items.map((i) => i.id) }));
  async function moveUp(i: number) {
    if (i === 0) return;
    const next = [...rundown];
    [next[i - 1], next[i]] = [next[i], next[i - 1]];
    if (await setOrder([...next, ...ordered.filter((x) => !isTopic(x))])) links.reload();
  }
  async function toIdeas(item: ItemCard) {
    if (await save(() => supabase.from('item_episodes').delete().eq('item_id', item.id).eq('episode_id', id), 'Moved to Ideas')) {
      setOpen(null);
      reload();
    }
  }
  async function pickIdea(item: ItemCard) {
    if (!ep) return flash('Make an episode first');
    if (await attach(item.id)) {
      // Not read yet and nobody has asked: ask Grok now.
      if (!researched(item)) {
        const { count } = await supabase.from('research_requests').select('id', { count: 'exact', head: true }).eq('item_id', item.id).neq('status', 'cancelled');
        if (!count) await askToRead(item, id);
      }
      setTab('episode');
      flash(`Added to ${ep.title}`);
    }
    reload();
  }

  /** Guest and fun fact are items on the episode (guest_idea / fun_fact), as in the full prep room. */
  async function setDetail(kind: 'guest_idea' | 'fun_fact', value: string) {
    const v = value.trim();
    const cur = kind === 'guest_idea' ? guest : fact;
    const was = cur ? (kind === 'guest_idea' ? cur.guest_name ?? cur.title : cur.title) : '';
    if (v === was) return;
    let ok: boolean;
    if (!v && cur) ok = await save(() => supabase.from('item_episodes').delete().eq('item_id', cur.id).eq('episode_id', id));
    else if (cur)
      ok = await save(() =>
        supabase.from('items').update(kind === 'guest_idea' ? { guest_name: v, title: `Guest: ${v}` } : { title: v }).eq('id', cur.id),
      );
    else {
      setSaving((n) => n + 1);
      const res = await supabase.rpc('add_item', {
        title: kind === 'guest_idea' ? `Guest: ${v}` : v,
        item_type: kind,
        status: 'this_week',
        ...(kind === 'guest_idea' ? { guest_name: v } : {}),
      });
      setSaving((n) => n - 1);
      if (res.error) {
        flash(errorText(res.error));
        ok = false;
      } else ok = await attach(res.data as string);
    }
    reload();
    if (!ok) attached.reload();
  }

  async function setDate(day: string) {
    if (await save(() => supabase.from('episodes').update({ recording_date: day || null }).eq('id', id))) reloadEpisodes();
  }

  async function newEpisode() {
    setSaving((n) => n + 1);
    const res = await supabase.from('episodes').insert({ title: 'Next episode' }).select('id').single<{ id: string }>();
    setSaving((n) => n - 1);
    if (res.error) return flash(errorText(res.error));
    setEpId(res.data.id);
    reloadEpisodes();
  }

  async function copyBrief() {
    if (!ep) return;
    setSaving((n) => n + 1);
    const { data, error } = await supabase.rpc('grok_brief', { episode: id });
    setSaving((n) => n - 1);
    if (error) return flash(errorText(error));
    const ok = await copyText(buildBrief(data, allTopics.map((t) => t.slug)));
    flash(ok ? 'Brief copied. Paste it into Grok.' : 'Couldn’t copy. Use Grok on the full site.');
  }

  /** Read Grok's reply from the clipboard; if the browser won't allow that, show a box to paste into. */
  async function pasteReply() {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return setReplyBox(true);
    }
    let reply: unknown;
    try {
      reply = parseGrokReply(text);
    } catch {
      return setReplyBox(true);
    }
    setSaving((n) => n + 1);
    const { data, error } = await supabase.rpc('apply_grok_reply', { reply, episode: id });
    setSaving((n) => n - 1);
    if (error) return flash(errorText(error));
    const r = data as GrokApplyReport;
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

  return (
    <div className={'sv' + (rec ? ' sv-dark' : '')}>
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
                    {ep.recording_date
                      ? `${new Date(ep.recording_date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' })} · ${formatDay(ep.recording_date)}`
                      : 'Set the recording date'}
                  </span>
                  <input type="date" value={ep.recording_date ?? ''} onChange={(e) => setDate(e.target.value)} />
                </label>
                <h1>{ep.title}</h1>
              </div>
              <button className="sv-round" aria-label="Older episode" disabled={idx <= 0} onClick={() => { setEpId(eps[idx - 1].id); setOpen(null); }}>
                <Chevron d="M15 6l-6 6 6 6" />
              </button>
              <button className="sv-round" aria-label="Newer episode" disabled={idx >= eps.length - 1} onClick={() => { setEpId(eps[idx + 1].id); setOpen(null); }}>
                <Chevron d="M9 6l6 6-6 6" />
              </button>
            </div>
          )}
          {(tab === 'ideas' || !ep) && (
            <div>
              <div className="sv-date">{tab === 'ideas' ? 'Not on an episode yet' : 'No episodes yet'}</div>
              <h1>{tab === 'ideas' ? 'Ideas' : 'Episode'}</h1>
            </div>
          )}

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
        </header>
      )}

      {loadError && !rec && <p className="sv-error">{loadError}</p>}

      {tab === 'episode' && !ep && (
        <main className="sv-main">
          <p className="sv-muted">Nothing planned yet.</p>
          <button className="sv-primary" onClick={newEpisode}>New episode</button>
        </main>
      )}

      {tab === 'episode' && ep && (
        <main className="sv-main">
          <div className="sv-chips">
            {checks.map((c) => (
              <span key={c.label} className={'sv-chip' + (c.ok ? ' done' : '')}>
                <span className={'sv-dot ' + (c.ok ? 'ok' : 'wait')} aria-hidden="true" />
                <span className="sr-only">{c.ok ? 'Done: ' : 'Missing: '}</span>
                {c.label}
              </span>
            ))}
          </div>

          <section className="sv-section">
            <div className="sv-section-head">
              <h2>Rundown</h2>
              <span>{rundown.length} {rundown.length === 1 ? 'topic' : 'topics'}</span>
            </div>
            {attached.loading && !attached.data && <p className="sv-muted">Loading…</p>}
            {attached.data && rundown.length === 0 && <p className="sv-muted">No topics yet. Paste a link above or add one from Ideas.</p>}
            {rundown.map((t, i) => {
              const isOpen = open === t.id;
              const ready = isReady(t);
              const job = jobFor.get(t.id);
              const got = answer(t);
              const status = ready ? 'Researched' : job && job.status !== 'done' ? 'Waiting for Grok' : 'Not sent to Grok';
              return (
                <div key={t.id} className="sv-topic">
                  <button className="sv-topic-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
                    <span className="sv-n">{String(i + 1).padStart(2, '0')}</span>
                    <span className="sv-grow">
                      <span className="sv-title">{t.title}</span>
                      <span className="sv-meta">
                        {t.source && <b>{t.source}</b>}
                        {t.source && '·'}
                        <span className={'sv-dot ' + (ready ? 'ok' : 'wait')} aria-hidden="true" />
                        {status}
                      </span>
                    </span>
                    <Chevron d={isOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} size={16} />
                  </button>
                  {isOpen && (
                    <div className="sv-topic-body">
                      {t.summary ? <p>{t.summary}</p> : got ? <p className="sv-pre">{got.response}</p> : (
                        <p>{job ? 'Grok hasn’t read it yet. Copy the brief, paste it into Grok, then paste the reply.' : 'Grok hasn’t been asked to read this one.'}</p>
                      )}
                      {got && !t.summary && got.sources.length > 0 && <Sources urls={got.sources} />}
                      {t.talking_points.map((p) => (
                        <div key={p} className="sv-point"><span aria-hidden="true">—</span><span>{p}</span></div>
                      ))}
                      <div className="sv-actions">
                        {i > 0 && <button className="sv-pill" onClick={() => moveUp(i)}>Move up</button>}
                        {!ready && !job && <button className="sv-pill" onClick={async () => { await askToRead(t, id); asks.reload(); }}>Ask Grok to read it</button>}
                        <button className="sv-pill" onClick={() => toIdeas(t)}>Back to Ideas</button>
                        <a className="sv-pill" href={href('i', t.id)}>Open</a>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          <section className="sv-section sv-details">
            <h2>Details</h2>
            <Field key={`g-${id}-${guest?.id}`} label="Guest" placeholder="No guest" value={guest ? guest.guest_name ?? guest.title : ''} onCommit={(v) => setDetail('guest_idea', v)} />
            <Field key={`f-${id}-${fact?.id}`} label="Fun fact" placeholder="Add the fun fact" value={fact?.title ?? ''} onCommit={(v) => setDetail('fun_fact', v)} />
            <div className="sv-field">
              <span>{ep.quote_role === 'closer' ? 'Closing quote' : 'Opening quote'}</span>
              {quoteText ? <p className="sv-quote">{quoteText}</p> : <a className="sv-link" href={href('quotes', id)}>Choose a quote</a>}
            </div>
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
                  </li>
                ))}
              </ul>
            )}
            <p className="sv-hint">
              {pending
                ? 'Copy the brief, paste it into Grok, then copy Grok’s whole reply and tap Paste reply.'
                : 'Type anything in the box above, like “a fun fact about Rome”, and Grok goes and gets it.'}
            </p>
            <div className="sv-grid2">
              <button className="sv-secondary" onClick={copyBrief}>Copy brief</button>
              <button className="sv-primary" onClick={pasteReply}>Paste reply</button>
            </div>
            {replyBox && (
              <ApplyGrokReply
                episodeId={id}
                placeholder="Your browser blocked reading the clipboard. Paste Grok’s whole reply here."
                onApplied={reload}
              />
            )}
          </section>
        </main>
      )}

      {tab === 'ideas' && (
        <main className="sv-main sv-list">
          {ideas.map((i) => (
            <button key={i.id} className="sv-idea" onClick={() => pickIdea(i)}>
              <span className="sv-grow">
                <span className="sv-title">{i.title}</span>
                <span className="sv-meta">
                  {i.source && <b>{i.source}</b>}
                  {i.source && ' · '}Added by {i.added_by_name}
                </span>
              </span>
              <span className="sv-add" aria-hidden="true">Add</span>
              <span className="sr-only">to {ep?.title ?? 'the episode'}</span>
            </button>
          ))}
          {pool.data && ideas.length === 0 && <p className="sv-muted">Nothing waiting. Paste a link above.</p>}
          {pool.loading && !pool.data && <p className="sv-muted">Loading…</p>}
        </main>
      )}

      {rec && (
        <main className="sv-main sv-record">
          <div className="sv-row">
            <span className="sv-live"><span className="sv-dot rec" aria-hidden="true" />Recording · {ep?.title ?? 'No episode'}</span>
            <button className="sv-done" onClick={() => setTab('episode')}>Done</button>
          </div>
          {quoteText && <p className="sv-rec-quote">{quoteText}</p>}
          {rundown.map((t, i) => (
            <div key={t.id} className="sv-rec-item">
              <div className="sv-rec-meta">{String(i + 1).padStart(2, '0')}{t.source ? ` · ${t.source}` : ''}</div>
              <div className="sv-rec-title">{t.title}</div>
              {t.talking_points.map((p) => <div key={p} className="sv-rec-point">{p}</div>)}
              {t.talking_points.length === 0 && !t.summary && answer(t) && <div className="sv-rec-point sv-pre">{answer(t)!.response}</div>}
            </div>
          ))}
          {guest && (
            <div className="sv-rec-item sv-rec-point"><span className="sv-rec-label">Guest</span>{guest.guest_name ?? guest.title}</div>
          )}
          <div className="sv-rec-item sv-rec-point"><span className="sv-rec-label">Fun fact</span>{fact?.title ?? 'No fun fact yet'}</div>
        </main>
      )}

      {toast && <div className="sv-toast" role="status">{toast}</div>}

      <nav className="sv-nav" aria-label="Main">
        <div className="sv-tabs">
          {(['episode', 'ideas', 'record'] as Tab[]).map((k) => (
            <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>
              {k === 'episode' ? 'Episode' : k === 'ideas' ? 'Ideas' : 'Record'}
            </button>
          ))}
        </div>
      </nav>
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
        return (
          <a key={u} href={u} target="_blank" rel="noopener noreferrer">{host}</a>
        );
      })}
    </div>
  );
}

/** A text field that saves when you leave it or press return. */
function Field({ label, placeholder, value, onCommit }: { label: string; placeholder: string; value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <label className="sv-field">
      <span>{label}</span>
      <input
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => onCommit(v)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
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
