import { useEffect, useState, useRef, type ReactNode } from 'react';
import { supabase as db } from '../supabase';
import { formatDay, href, useApp, useRoute } from '../lib';
import { MenuIcon, MicIcon, StarIcon, CheckIcon } from '../components/Icons';
import type { ItemCard } from '../types';
import {
  addEntry,
  ask,
  changeEpisode,
  finish,
  get,
  setProgress,
  start,
  useBoard,
  useProducer,
  type Board,
} from '../rundown/data';
import { arrange, readNotes } from '../rundown/model';
import { Picks, QuoteDetails, TopicDetails, toggleStar, type Run } from '../rundown/Details';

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
  const { reloadEpisodes } = useApp();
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
          <h1>Next episode</h1>
          {board === null ? (
            <button
              className="rd-solid"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await start();
                  reloadEpisodes();
                })
              }
            >
              Start the next episode
            </button>
          ) : (
            !error && <p>Loading…</p>
          )}
          <p>
            <a href={href('episodes')}>Episodes</a> · <a href={href('account')}>Account</a>
          </p>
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
  const producer = useProducer(board, refresh);
  const { ep, items, links, quote } = board;
  const [head, ...args] = useRoute();
  const shared = head === 'share' ? args.join('/') : '';
  const [text, setText] = useState(shared);
  const [active, setActive] = useState('');
  const [menu, setMenu] = useState(false);
  const [picks, setPicks] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [session, setSession] = useState<string[] | null>(null);
  const recording = !!session;
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem('ta-size')) || 21);
  const [carry, setCarry] = useState<string[] | null>(null);
  const [story, setStory] = useState(''),
    [body, setBody] = useState('');
  const [name, setName] = useState(ep.title);
  const [day, setDay] = useState(ep.recording_date || '');
  const progress = readNotes(ep.notes).progress;
  const covered = progress?.covered ?? [];
  const { history, topics, manual } = arrange(items, links, progress?.order ?? session ?? undefined);
  const ordered = sorting
    ? draft.map((id) => topics.find((i) => i.id === id)).filter((i): i is ItemCard => !!i)
    : topics;
  const common = { board, busy, run };
  const drag = useRef<{ from: number; to: number } | null>(null);
  const [target, setTarget] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  useAwake(recording);
  useEffect(() => {
    if (shared) {
      setText(shared);
      setSession(null);
      setMenu(false);
      setSorting(false);
      window.setTimeout(() => input.current?.focus(), 100);
    }
  }, [shared]);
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
    setPicks(false);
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
    const discussion = index !== undefined && item;
    const n = index !== undefined ? index + 3 : key === 'quote' ? 1 : 2;
    return (
      <div
        key={key}
        className={
          'rd-row' +
          (open ? ' is-open' : '') +
          (done && recording ? ' is-done' : '') +
          (sorting && target === index ? ' is-target' : '')
        }
        data-sort={index}
      >
        <div className="rd-line">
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
            {!discussion && !recording && (
              <span className="rd-label">{n === 1 ? '01   Opening quote' : '02   History'}</span>
            )}
            <span>{title}</span>
          </button>
          {discussion && !recording && !sorting && (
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
          {!discussion && !recording && !sorting && (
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
  const opener = recording
    ? 'Opening quote'
    : quote
      ? '“' + quote.text.slice(0, 73) + (quote.text.length > 73 ? '…' : '') + '”'
      : 'Choose a quote';
  const historyTitle = history?.title ?? (recording ? 'History' : 'Add a historical story');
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
              if (await run(() => changeEpisode(ep, { title: name.trim(), recording_date: day || null }), 'Saved')) {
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
          <a href={href('episodes')}>Previous episodes</a>
          <a href={href('home')}>Full prep room</a>
          <a href={href('account')}>Account</a>
          <details>
            <summary>Share from iPhone</summary>
            <p>
              In Shortcuts, create “Add to True Adam”. Turn on Show in Share Sheet for URLs. URL Encode the Shortcut
              Input. Add a URL action with <b>https://simualpha.com/#/share/</b> followed by the encoded result. Finish
              with Open URLs. Tap Add on the site to save.
            </p>
          </details>
          <button onClick={() => db.auth.signOut()}>Sign out</button>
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
          <span className="rd-word">{recording ? ep.title : 'TRUE ADAM'}</span>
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
        </header>
        {!recording && (
          <>
            <h1>{ep.title}</h1>
            {ep.recording_date && <small className="rd-date">{formatDay(ep.recording_date)}</small>}
            <form
              className="rd-entry"
              onSubmit={async (e) => {
                e.preventDefault();
                const value = text.trim();
                if (!value) return;
                if (await run(() => addEntry(board, value))) {
                  setText('');
                  setActive('');
                  setSorting(false);
                  if (shared) window.location.hash = '/';
                }
              }}
            >
              <input
                ref={input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                aria-label="Link or topic"
                placeholder="Paste a link or type a topic"
                enterKeyHint="done"
                readOnly={busy}
              />
              <button type="submit" className="rd-solid" disabled={busy || !text.trim()}>
                Add
              </button>
            </form>
          </>
        )}
        <section className="rd-list" aria-label="Episode rundown">
          {!sorting && segment('quote', opener, <QuoteDetails {...common} recording={recording} />)}
          {!sorting &&
            segment(
              history?.id ?? 'history',
              historyTitle,
              history ? (
                <TopicDetails {...common} item={history} recording={recording} />
              ) : recording ? (
                <div className="rd-detail">No story selected.</div>
              ) : (
                <div className="rd-detail">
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
                  <button
                    className="rd-action"
                    disabled={busy}
                    onClick={() =>
                      run(
                        () =>
                          ask(
                            ep.id,
                            null,
                            'Suggest a historical story for the opening. Add a note tagged history to the inbox with a source, a 60–90 second narrative and a question leading into our discussion.',
                          ),
                        'History request queued',
                      )
                    }
                  >
                    Ask Grok for a story
                  </button>
                </div>
              ),
            )}
          {!recording && (
            <div className="rd-section">
              <h2>Discussion</h2>
              {sorting ? (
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
              ) : (
                topics.length > 1 &&
                !progress && (
                  <button
                    onClick={() => {
                      setActive('');
                      setDraft(topics.map((t) => t.id));
                      setSorting(true);
                    }}
                  >
                    {manual ? 'Manual order' : 'Reorder'}
                  </button>
                )
              )}
            </div>
          )}
          {ordered.map((item, i) => {
            const answer = board.asks.find((a) => a.item_id === item.id && a.response?.match(/^Title:\s*/i));
            const title =
              item.url && item.title.startsWith((item.source ?? '') + ' · ')
                ? answer?.response
                    ?.split('\n')[0]
                    .replace(/^Title:\s*/i, '')
                    .slice(0, 150) || item.title
                : item.title;
            return segment(item.id, title, <TopicDetails {...common} item={item} recording={recording} />, item, i);
          })}
          {!ordered.length && !recording && (
            <p className="rd-muted">Add the first topic above or check Grok’s picks.</p>
          )}
        </section>
        {!recording && !sorting && (
          <aside>
            <button className="rd-toggle" aria-expanded={picks} onClick={() => setPicks(!picks)}>
              Grok’s picks <span>{picks ? '−' : '+'}</span>
            </button>
            {picks && <Picks producer={producer} {...common} onChange={refresh} />}
          </aside>
        )}
      </main>
    </div>
  );
}
