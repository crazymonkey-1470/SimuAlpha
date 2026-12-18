import Account from './Account';
import { Organizer } from '../rundown/Organizer';
import { LinkBox, SourceMark } from '../rundown/LinkBox';
import { episodeNumber, subtitle, renameEpisode } from '../rundown/episodes.js';
import { useEffect, useState, useRef, type ReactNode } from 'react';
import { supabase as db } from '../supabase';
import { formatDay, useApp, useRoute } from '../lib';
import { MenuIcon, MicIcon, StarIcon, CheckIcon } from '../components/Icons';
import type { ItemCard } from '../types';
import {
  addEntry,
  changeEpisode,
  finish,
  get,
  setProgress,
  breakdownFor,
  useBoard,
  useProducer,
  type Board,
} from '../rundown/data';
import { arrange, readNotes, breakdownTitle, isHistory } from '../rundown/model';
import { Source, QuoteDetails, TopicDetails, toggleStar, type Run } from '../rundown/Details';

function useAwake(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let lock: WakeLockSentinel | undefined,
      live = true;
    const keep = async () => {
      if (!navigator.wakeLock || document.hidden || !live || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (!live) await lock.release();
      } catch {
        /* Low Power Mode can block this. */
      }
    };
    const meta = document.querySelector('meta[name=theme-color]');
    const prev = meta?.getAttribute('content');
    meta?.setAttribute('content', '#17221f');
    void keep();
    document.addEventListener('visibilitychange', keep);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', keep);
      void lock?.release().catch(() => {});
      if (prev) meta?.setAttribute('content', prev);
    };
  }, [active]);
}

export default function Simple() {
  const { board, refresh, error } = useBoard();
  const { reloadEpisodes, episodes } = useApp();
  const current = board?.ep.id;
  useEffect(() => {
    if (current && !episodes.some((e) => e.id === current)) reloadEpisodes();
  }, [current]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const locked = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run: Run = async (task, success) => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setProblem('');
    setNotice('');
    try {
      const result = await task();
      const message = success ?? (typeof result === 'string' ? result : '');
      if (message) {
        setNotice(message);
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setNotice(''), 3000);
      }
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    } finally {
      await refresh();
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="rd">
      {board ? (
        <Rundown key={board.ep.id} board={board} refresh={refresh} run={run} busy={busy} />
      ) : (
        <main className="rd-main">
          <span className="rd-word">TRUE ADAM</span>
          <h1>Whiteboard</h1>
          {!error && <p>Loading…</p>}
          {error && <Account />}
        </main>
      )}
      {problem || error ? (
        <div className="rd-toast rd-error" role="alert">
          {problem || error}
          <button
            onClick={() => {
              setProblem('');
              void refresh();
            }}
          >
            {problem ? 'Dismiss' : 'Retry'}
          </button>
        </div>
      ) : (
        (notice || busy) && (
          <div className="rd-toast" role="status">
            {notice || 'Saving…'}
          </div>
        )
      )}
    </div>
  );
}

function Rundown({
  board,
  refresh,
  run,
  busy,
}: {
  board: Board;
  refresh: () => Promise<void>;
  run: Run;
  busy: boolean;
}) {
  const { me, reloadEpisodes } = useApp();
  const { ep, items, links, quote } = board;
  const [head, ...args] = useRoute();
  useEffect(() => {
    document.title =
      'True Adam · ' +
      (head === 'episode' ? 'Episode ' + episodeNumber(ep.title) : head === 'account' ? 'Account' : 'Whiteboard');
  }, [head, ep.title]);
  const shared = head === 'share' ? args.join('/') : '';
  const number = episodeNumber(ep.title);
  const [reveal, setReveal] = useState('');
  const [active, setActive] = useState('');
  const [menu, setMenu] = useState(false);
  const whiteboard = head !== 'episode' && head !== 'account';
  const [sorting, setSorting] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [session, setSession] = useState<string[] | null>(null);
  const recording = !!session && head === 'episode';
  const producer = useProducer(board, refresh, recording);
  const { plan } = producer;
  const dates = new Map(links.map((l) => [l.item_id, l.created_at]));
  const newest = [...items].sort((a, b) =>
    (dates.get(b.id) ?? b.created_at).localeCompare(dates.get(a.id) ?? a.created_at),
  );
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem('ta-size')) || 21);
  const [carry, setCarry] = useState<string[] | null>(null);
  const [story, setStory] = useState(''),
    [body, setBody] = useState('');
  const [name, setName] = useState(ep.title);
  const [day, setDay] = useState(ep.recording_date || '');
  const progress = readNotes(ep.notes).progress;
  const covered = progress?.covered ?? [];
  const { history, topics, manual } = arrange(
    items,
    links,
    progress?.order ?? session ?? undefined,
    plan?.discussion.map((d) => d.id),
  );
  const ordered = sorting
    ? draft.map((id) => topics.find((i) => i.id === id)).filter((i): i is ItemCard => !!i)
    : topics;
  const common = { board, busy, run, producer };
  const drag = useRef<{ from: number; to: number } | null>(null);
  const [target, setTarget] = useState(-1);
  useEffect(() => {
    if (!reveal || !items.some((i) => i.id === reveal)) return;
    document.getElementById('topic-' + reveal)?.scrollIntoView({ block: 'nearest' });
    setReveal('');
  }, [reveal, items]);
  useAwake(recording);
  useEffect(() => {
    if (head !== 'episode') {
      setSession(null);
      setCarry(null);
      setMenu(false);
      setSorting(false);
    }
    setActive('');
  }, [head]);
  useEffect(() => {
    if (!sorting) return;
    if (draft.length !== topics.length || topics.some((i) => !draft.includes(i.id))) setSorting(false);
  }, [draft, topics, sorting]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [menu]);
  const mode = () => {
    setSession(recording ? null : topics.map((t) => t.id));
    setActive('');
    setMenu(false);
    setSorting(false);
    window.scrollTo(0, 0);
  };
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= draft.length) return;
    const next = [...draft];
    next.splice(to, 0, ...next.splice(from, 1));
    setDraft(next);
  }
  async function saveOrder(auto: boolean) {
    if (
      await run(
        () =>
          auto
            ? get(db.from('item_episodes').update({ position: null }).eq('episode_id', ep.id))
            : get(db.rpc('set_running_order', { episode: ep.id, items: [...(history ? [history.id] : []), ...draft] })),
        auto ? 'Sorted by votes' : 'Order saved',
      )
    )
      setSorting(false);
  }
  async function mark(key: string) {
    const updated = covered.includes(key) ? covered.filter((x) => x !== key) : [...covered, key];
    await run(() => setProgress(ep, { order: topics.map((i) => i.id), covered: updated }));
  }
  function toggle(key: string) {
    setActive(active === key ? '' : key);
  }
  function changeZoom(n: number) {
    setZoom(n);
    localStorage.setItem('ta-size', String(n));
  }
  function segment(key: string, title: string, detail: ReactNode, item?: ItemCard, index?: number) {
    const open = active === key && !sorting;
    const done = covered.includes(key);
    const breakdown = item?.url ? breakdownFor(board, item.id) : undefined;
    const state = breakdown?.response
      ? 'Grok breakdown'
      : !breakdown
        ? ''
        : producer.status === 'manual'
          ? 'Ask Grok manually'
          : producer.status === 'retry'
            ? 'Retry Grok'
            : producer.status === 'running'
              ? 'Researching…'
              : 'Queued';
    const n = index !== undefined ? index + 3 : key === 'quote' ? 1 : 2;
    return (
      <div
        key={key}
        id={'topic-' + key}
        role="listitem"
        data-kind={whiteboard ? item?.source || 'Idea' : undefined}
        className={
          'rd-row' +
          (open ? ' is-open' : '') +
          (done && recording ? ' is-done' : '') +
          (sorting && target === index ? ' is-target' : '')
        }
        data-sort={index}
      >
        <div className="rd-line">
          {!whiteboard && !recording && !sorting && <span className="rd-index">{String(n).padStart(2, '0')}</span>}
          {recording && (
            <button
              disabled={busy}
              className="rd-number"
              aria-pressed={done}
              aria-label={(done ? 'Reopen ' : 'Mark covered: ') + title}
              onClick={() => mark(key)}
            >
              {done ? <CheckIcon size={21} /> : String(n).padStart(2, '0')}
            </button>
          )}
          {sorting && index !== undefined && (
            <button
              className="rd-grip"
              aria-label={'Drag ' + title}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { from: index, to: index };
                setTarget(index);
              }}
              onPointerMove={(e) => {
                if (!drag.current) return;
                if (e.clientY < 70) window.scrollBy(0, -12);
                if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
                const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-sort]');
                if (hit) {
                  drag.current.to = Number(hit.dataset.sort);
                  setTarget(drag.current.to);
                }
              }}
              onPointerCancel={() => {
                drag.current = null;
                setTarget(-1);
              }}
              onPointerUp={() => {
                if (drag.current) move(drag.current.from, drag.current.to);
                drag.current = null;
                setTarget(-1);
              }}
            >
              ⠿
            </button>
          )}
          <button className="rd-subject" disabled={sorting} aria-expanded={open} onClick={() => toggle(key)}>
            {whiteboard && item && (
              <span className="rd-byline">
                {item.url && <SourceMark name={item.source || ''} />}
                {item.url
                  ? item.source === 'X'
                    ? 'Post'
                    : item.source || 'Link'
                  : isHistory(item)
                    ? 'History'
                    : 'Idea'}{' '}
                · {item.added_by_name || 'Crew'}
              </span>
            )}
            <span>{title}</span>
            {whiteboard && state && <span className="rd-byline">{state} ›</span>}
            {!whiteboard && !recording && !sorting && item?.url && (
              <span className="rd-byline">
                <SourceMark name={item.source || ''} />
                {item.source === 'X' ? 'Post' : item.source || 'Link'}
                {state && <span className={breakdown?.response ? 'rd-ready' : ''}> · {state}</span>}
              </span>
            )}
          </button>
          {whiteboard && item && (
            <button
              className="rd-vote"
              aria-pressed={item.highlighted_by.includes(me.id)}
              aria-label={'Star ' + title + ', ' + item.highlight_count + ' of 3'}
              disabled={busy}
              onClick={() => run(() => toggleStar(item, me.id))}
            >
              <StarIcon filled={item.highlighted_by.includes(me.id)} size={19} />
              {item.highlight_count}/3
            </button>
          )}
          {!whiteboard && !recording && !sorting && (
            <button
              className="rd-chevron"
              aria-label={open ? 'Collapse ' + title : 'Expand ' + title}
              onClick={() => toggle(key)}
            >
              {open ? '−' : '›'}
            </button>
          )}
          {sorting && index !== undefined && (
            <>
              <button
                className="rd-arrow"
                aria-label={'Move up ' + title}
                disabled={!index}
                onClick={() => move(index, index - 1)}
              >
                ↑
              </button>
              <button
                className="rd-arrow"
                aria-label={'Move down ' + title}
                disabled={index === draft.length - 1}
                onClick={() => move(index, index + 1)}
              >
                ↓
              </button>
            </>
          )}
        </div>
        {open && detail}
      </div>
    );
  }
  const words = quote?.text || plan?.quote?.text;
  const opener =
    recording || !words ? 'Opening quote' : '“' + words.slice(0, 73) + (words.length > 73 ? '…' : '') + '”';
  const past = plan?.history;
  const historyTitle = history?.title ?? past?.title ?? 'A moment in history';
  const openFinish = () => {
    setMenu(false);
    setCarry(items.filter((i) => !covered.includes(i.id)).map((i) => i.id));
    window.scrollTo(0, 0);
  };
  const extra = menu && (
    <div className="rd-pop">
      <button className="rd-close" onClick={() => setMenu(false)}>
        Close menu
      </button>
      {recording ? (
        <>
          <div className="rd-actions">
            <button disabled={zoom <= 17} onClick={() => changeZoom(zoom - 2)}>
              A−
            </button>
            Text size
            <button disabled={zoom >= 31} onClick={() => changeZoom(zoom + 2)}>
              A+
            </button>
          </div>
          <button onClick={openFinish}>Finish episode</button>
        </>
      ) : (
        <>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run(
                  () => changeEpisode(ep, { title: renameEpisode(ep.title, name), recording_date: day || null }),
                  'Saved',
                )
              ) {
                reloadEpisodes();
                setMenu(false);
              }
            }}
          >
            <label>
              Episode name
              <input value={name} required onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Recording date
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
            <button className="rd-solid" disabled={busy || !name.trim()}>
              Save details
            </button>
          </form>
          {progress && (
            <button
              onClick={() =>
                confirm('Clear the shared recording checkmarks and unlock the order?') &&
                run(() => setProgress(ep, null), 'Reset')
              }
            >
              Reset recording progress
            </button>
          )}
          <button onClick={openFinish}>Finish episode</button>
        </>
      )}
    </div>
  );
  if (carry)
    return (
      <main className="rd-main">
        <h1>Finish episode</h1>
        <p>Checked subjects move to the next episode. Everything else stays with this recording.</p>
        {items.map((i) => (
          <label className="rd-check" key={i.id}>
            <input
              type="checkbox"
              checked={carry.includes(i.id)}
              onChange={() => setCarry(carry.includes(i.id) ? carry.filter((id) => id !== i.id) : [...carry, i.id])}
            />
            {i.title}
          </label>
        ))}
        <div className="rd-actions">
          <button disabled={busy} onClick={() => setCarry(null)}>
            Cancel
          </button>
          <button
            disabled={busy}
            className="rd-solid"
            onClick={async () => {
              if (await run(() => finish(board, carry), 'Episode recorded')) reloadEpisodes();
            }}
          >
            Finish &amp; carry {carry.length}
          </button>
        </div>
      </main>
    );
  return (
    <div
      className={recording ? 'rd-screen rd-studio' : 'rd-screen'}
      style={{ '--segments': topics.length + 2, '--read-size': zoom + 'px' } as React.CSSProperties}
    >
      <main className="rd-main">
        <header className="rd-head">
          <span className="rd-word">
            {recording ? (
              'Episode ' + number
            ) : (
              <>
                <svg
                  width="25"
                  height="26"
                  viewBox="0 0 25 26"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeWidth="2.8"
                  aria-hidden="true"
                >
                  <path d="M2 11v4m5-9v14M12 2v22m5-16v10m5-8v6" />
                </svg>
                True Adam
              </>
            )}
          </span>
          {head === 'episode' && (
            <>
              <button className="rd-record" onClick={mode}>
                {!recording && <MicIcon size={17} />}
                {recording ? 'Back to prep' : 'Recording view'}
              </button>
              <button
                className="rd-menu"
                aria-expanded={menu}
                aria-label="Menu"
                onClick={() => {
                  setName(ep.title);
                  setDay(ep.recording_date ?? '');
                  setMenu(!menu);
                }}
              >
                <MenuIcon size={21} />
              </button>
              {menu && (
                <>
                  <button className="rd-dismiss" aria-label="Dismiss menu" onClick={() => setMenu(false)} />
                  {extra}
                </>
              )}
            </>
          )}
        </header>
        {!recording && (
          <nav className="rd-tabs" aria-label="Main">
            <a href="#/" aria-current={whiteboard ? 'page' : undefined}>
              Whiteboard
            </a>
            <a href="#/episode" aria-current={head === 'episode' ? 'page' : undefined}>
              Episode {number}
            </a>
            <a href="#/account" aria-current={head === 'account' ? 'page' : undefined}>
              Account
            </a>
          </nav>
        )}
        {head === 'account' ? (
          <div className="rd-account">
            <Account />
          </div>
        ) : whiteboard ? (
          <>
            <div className="rd-hero">
              <div className="rd-kicker">
                Prep for Episode {number}
                {ep.recording_date && <> · {formatDay(ep.recording_date)}</>}
              </div>
              <h1>Whiteboard</h1>
            </div>
            <LinkBox
              {...common}
              shared={shared}
              onAdded={(id) => {
                setActive('');
                setReveal(id);
              }}
            />
            <section aria-label="Whiteboard ideas">
              <div className="rd-section">
                <h2>{items.length === 1 ? '1 idea' : items.length + ' ideas'}</h2>
                <a href="#/episode">View episode →</a>
              </div>
              {items.length ? (
                <div className="rd-notes" role="list">
                  {newest.map((item) => {
                    const answer = breakdownFor(board, item.id);
                    return segment(
                      item.id,
                      breakdownTitle(item, answer?.response),
                      <TopicDetails {...common} item={item} recording={false} />,
                      item,
                    );
                  })}
                </div>
              ) : (
                <div className="rd-blank">
                  <svg
                    width="70"
                    height="56"
                    viewBox="0 0 70 56"
                    aria-hidden="true"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                    fill="none"
                  >
                    <path d="M6 10l35-5 6 38-35 6z" fill="#f9eab7" />
                    <path d="M26 7l39 6-4 28-13 10-28-4z" fill="#e1eddf" />
                    <path d="M48 51l2-12 11 2M31 20l22 3m-23 4 18 3" />
                  </svg>
                  <h3>What should we talk about?</h3>
                  <p>Drop a link or an idea above. Everyone’s picks will show up here and in Episode {number}.</p>
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            {!recording && (
              <>
                <div className="rd-hero">
                  <div className="rd-kicker">
                    Next episode{ep.recording_date && <> · {formatDay(ep.recording_date)}</>}
                  </div>
                  <h1>Episode {number}</h1>
                  {subtitle(ep.title) && <p>{subtitle(ep.title)}</p>}
                </div>
                <Organizer {...common} />
              </>
            )}
            <section className="rd-list" aria-label="Episode rundown">
              {!recording && (
                <div className="rd-section">
                  <h2>Show order</h2>
                  {topics.length > 1 && !progress && !sorting && (
                    <button
                      onClick={() => {
                        setActive('');
                        setDraft(topics.map((t) => t.id));
                        setSorting(true);
                      }}
                    >
                      {manual ? 'Manual order' : 'Reorder'}
                    </button>
                  )}
                  {sorting && (
                    <div className="rd-actions">
                      <button onClick={() => setSorting(false)}>Cancel</button>
                      {manual && (
                        <button disabled={busy} onClick={() => saveOrder(true)}>
                          By votes
                        </button>
                      )}
                      <button disabled={busy} onClick={() => saveOrder(false)}>
                        Save
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div role="list" className="rd-order">
                {!sorting && segment('quote', opener, <QuoteDetails {...common} recording={recording} />)}
                {!sorting &&
                  segment(
                    history?.id ?? 'history',
                    historyTitle,
                    history ? (
                      <TopicDetails {...common} item={history} recording={recording} />
                    ) : (
                      <div className="rd-detail">
                        {past ? (
                          <>
                            <small>Grok suggestion</small>
                            <p>{past.text}</p>
                            <Source url={past.url} />
                          </>
                        ) : (
                          recording && 'No story selected.'
                        )}
                        {!recording && (
                          <details open={!past}>
                            <summary>{past ? 'Choose another story' : 'Add a story'}</summary>
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                if (await run(() => addEntry(board, story, true, body.trim()))) {
                                  setStory('');
                                  setBody('');
                                  setActive('');
                                }
                              }}
                            >
                              <input
                                placeholder="Story title"
                                aria-label="Story title"
                                required
                                value={story}
                                onChange={(e) => setStory(e.target.value)}
                              />
                              <textarea
                                placeholder="What happened? (optional)"
                                aria-label="Story"
                                rows={3}
                                value={body}
                                onChange={(e) => setBody(e.target.value)}
                              />
                              <button className="rd-solid" disabled={busy || !story.trim()}>
                                Add story
                              </button>
                            </form>
                          </details>
                        )}
                      </div>
                    ),
                  )}
                {ordered.map((item, i) => {
                  const answer = breakdownFor(board, item.id);
                  const title =
                    plan?.discussion.find((d) => d.id === item.id)?.title || breakdownTitle(item, answer?.response);
                  return segment(
                    item.id,
                    title,
                    <TopicDetails {...common} item={item} recording={recording} />,
                    item,
                    i,
                  );
                })}
              </div>
              {!ordered.length && !recording && (
                <div className="rd-empty">
                  <span className="rd-index">03</span>
                  <span>
                    Discussion topics
                    <small>
                      Add a link or topic on the <a href="#/">Whiteboard</a>.
                    </small>
                  </span>
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
