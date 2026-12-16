import { useState, type ReactNode } from 'react';
import { useApp, href, useLoad } from '../lib';
import type { ItemCard, QuoteCard, ResearchRequest } from '../types';
import { supabase as db } from '../supabase';
import { ApplyGrokReply, BriefGrokButton } from '../components/GrokDesk';
import { addEntry, ask, attach, detach, get, linkRequest, changeEpisode, type Board, type useProducer } from './data';
import { safeUrl, isHistory } from './model';

export type Run = (task: () => Promise<unknown>, success?: string) => Promise<boolean>;
type Common = { board: Board; run: Run; busy: boolean };
export function Source({ url, children }: { url?: string | null; children?: ReactNode }) {
  const link = safeUrl(url);
  return link ? (
    <a className="rd-source" href={link.href} rel="noopener noreferrer" target="_blank">
      {children || link.hostname.replace(/^www\./, '')} ↗
    </a>
  ) : null;
}
export function Answer({ job }: { job: ResearchRequest }) {
  return (
    <div className="rd-answer">
      <small>{job.request === linkRequest ? 'Link research' : job.request}</small>
      {job.response ? (
        <>
          <p>{job.response}</p>
          {job.sources.map((url, i) => (
            <Source key={i} url={url} />
          ))}
        </>
      ) : (
        <p className="rd-muted">Queued for Grok</p>
      )}
    </div>
  );
}
export function Story({ item }: { item: ItemCard }) {
  return (
    <>
      <Source url={item.url}>{item.source}</Source>
      {item.summary && <p>{item.summary}</p>}
      {item.why_them && <p>{item.why_them}</p>}
      {item.talking_points.length > 0 && (
        <ul>
          {item.talking_points.map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ul>
      )}
    </>
  );
}
export function TopicDetails({ board, item, run, busy, recording }: Common & { item: ItemCard; recording: boolean }) {
  const { me, profiles } = useApp();
  const [mode, setMode] = useState<'note' | 'ask' | 'edit'>('note');
  const [note, setNote] = useState('');
  const [question, setQuestion] = useState('');
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary ?? '');
  const jobs = board.asks.filter((j) => j.item_id === item.id);
  const notes = board.comments.filter((c) => c.item_id === item.id);
  const canEdit = item.added_by === me.id || me.role === 'producer';
  const input = mode === 'ask' ? question : mode === 'edit' ? title : note;
  async function submit() {
    const text = input.trim();
    if (!text) return;
    if (mode === 'ask') {
      if (await run(() => ask(board.ep.id, item.id, text), 'Research queued')) setQuestion('');
    } else if (mode === 'edit') {
      if (
        await run(
          () =>
            get(
              db
                .from('items')
                .update({ title: text, summary: summary.trim() || null })
                .eq('id', item.id)
                .select('id')
                .single(),
            ),
          'Saved',
        )
      )
        setMode('note');
    } else if (await run(() => get(db.from('comments').insert({ item_id: item.id, body: text })), 'Note added'))
      setNote('');
  }
  return (
    <div className="rd-detail">
      {!recording && (
        <small>
          {item.grok_pick ? 'Grok' : item.added_by_name}
          {item.highlighted_by.length > 0
            ? ' · Starred by ' + item.highlighted_by.map((id) => profiles.get(id)?.display_name || 'crew').join(', ')
            : ''}
        </small>
      )}
      <Story item={item} />
      {jobs
        .filter((j) => !recording || j.response)
        .map((j) => (
          <Answer job={j} key={j.id} />
        ))}
      {notes.map((c) => (
        <p key={c.id}>
          <b>{profiles.get(c.author_id ?? '')?.display_name ?? 'Producer'}</b> · {c.body}
        </p>
      ))}
      {recording &&
        !item.url &&
        !item.summary &&
        !item.talking_points.length &&
        !notes.length &&
        !jobs.some((j) => j.response) && <small>No notes yet</small>}
      {!recording && (
        <>
          <div className="rd-actions">
            <button aria-pressed={mode === 'note'} onClick={() => setMode('note')}>
              Note
            </button>
            <button aria-pressed={mode === 'ask'} onClick={() => setMode('ask')}>
              Ask Grok
            </button>
            {canEdit && (
              <button aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
                Edit
              </button>
            )}
            <button
              onClick={() =>
                confirm('Remove from this episode? The original stays in the prep room.') &&
                run(() => detach(board.ep.id, item.id), 'Removed from episode')
              }
              disabled={busy}
            >
              Remove
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <textarea
              rows={2}
              value={input}
              aria-label={mode === 'note' ? 'Shared note' : mode === 'ask' ? 'Research question' : 'Subject'}
              placeholder={
                mode === 'note' ? 'Add a shared note…' : mode === 'ask' ? 'What should Grok look into?' : 'Subject'
              }
              onChange={(e) => (mode === 'note' ? setNote : mode === 'ask' ? setQuestion : setTitle)(e.target.value)}
            />
            {mode === 'edit' && (
              <textarea
                rows={4}
                value={summary}
                placeholder="Background or story"
                aria-label="Background or story"
                onChange={(e) => setSummary(e.target.value)}
              />
            )}
            <button className="rd-solid" disabled={busy || !input.trim()}>
              {mode === 'note' ? 'Add note' : mode === 'ask' ? 'Queue research' : 'Save changes'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
export function QuoteDetails({ board, run, busy, recording }: Common & { recording: boolean }) {
  const [choose, setChoose] = useState(!board.quote);
  const [text, setText] = useState(''),
    [author, setAuthor] = useState('');
  const bank = useLoad<QuoteCard[]>(
    () =>
      choose && !recording
        ? db.from('quote_cards').select('*').order('used_count').order('created_at', { ascending: false }).limit(60)
        : Promise.resolve({ data: [], error: null }),
    [choose, recording],
  );
  const q = board.quote;
  return (
    <div className="rd-detail">
      {q ? (
        <>
          <p className="rd-quote">“{q.text}”</p>
          <small>
            {q.author}
            {q.source ? ' · ' + q.source : ''}
            {!q.verified ? ' · Unverified' : ''}
          </small>
          <Source url={q.source_url} />
          {q.context && <p>{q.context}</p>}
          {q.questions.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </>
      ) : (
        <p>No opening quote selected.</p>
      )}
      {!recording && (
        <>
          {q && (
            <button className="rd-action" onClick={() => setChoose(!choose)}>
              {choose ? 'Close picker' : 'Change quote'}
            </button>
          )}
          {choose && (
            <>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (
                    await run(
                      () =>
                        get(
                          db.rpc('add_quote', {
                            quote: text.trim(),
                            author: author.trim(),
                            episode_id: board.ep.id,
                            role: 'opener',
                          }),
                        ),
                      'Quote added',
                    )
                  ) {
                    setChoose(false);
                    setText('');
                    setAuthor('');
                  }
                }}
              >
                <textarea
                  rows={2}
                  required
                  value={text}
                  placeholder="Your own quote"
                  aria-label="Quote"
                  onChange={(e) => setText(e.target.value)}
                />
                <input
                  value={author}
                  required
                  placeholder="Who said it?"
                  aria-label="Author"
                  onChange={(e) => setAuthor(e.target.value)}
                />
                <button disabled={busy || !author.trim() || text.trim().length < 3} className="rd-solid">
                  Use quote
                </button>
              </form>
              {bank.error && <p role="alert">{bank.error}</p>}
              {bank.data
                ?.filter((c) => c.id !== q?.id)
                .slice(0, 5)
                .map((c) => (
                  <button
                    className="rd-option"
                    key={c.id}
                    disabled={busy}
                    onClick={async () => {
                      if (
                        await run(
                          () => changeEpisode(board.ep, { quote_id: c.id, quote_role: 'opener' }),
                          'Opening quote saved',
                        )
                      )
                        setChoose(false);
                    }}
                  >
                    “{c.text}” — {c.author}
                  </button>
                ))}
              <a href={href('quotes', board.ep.id)}>Full quote bank</a>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function Picks({
  board,
  run,
  busy,
  onChange,
  producer,
}: Common & { onChange: () => void; producer: ReturnType<typeof useProducer> }) {
  const dbUser = useApp().me.id;
  const [kind, setKind] = useState<'picks' | 'requests' | 'transfer'>('picks');
  const list = useLoad<ItemCard[]>(
    () =>
      db
        .from('item_cards')
        .select('*')
        .in('status', ['inbox', 'this_week'])
        .eq('episode_ids', '{}')
        .order('created_at', { ascending: false })
        .limit(100),
    [board.ep.id, producer.status],
  );
  const ideas = list.data ?? [];
  const jobs = board.asks.filter((j) => !j.item_id);
  const [question, setQuestion] = useState('');
  const [others, setOthers] = useState(false);
  const isPick = (i: ItemCard) => i.grok_pick || i.added_by_name === 'Grok' || i.added_by === null;
  const visible = ideas.filter((i) => (others ? !isPick(i) : isPick(i)));
  async function decide(item: ItemCard, accept: boolean) {
    if (
      await run(
        async () => {
          if (!accept)
            return get(
              db
                .from('items')
                .update({ status: 'archived' })
                .eq('id', item.id)
                .eq('status', item.status)
                .select('id')
                .single(),
            );
          if (item.quote && item.item_type === 'note') {
            await get(
              db.rpc('add_quote', {
                quote: item.quote,
                author: item.source || 'Unknown',
                context: item.summary,
                questions: item.talking_points,
                source_url: item.url,
                role: 'opener',
                episode_id: board.ep.id,
              }),
            );
            return get(db.from('items').update({ status: 'archived' }).eq('id', item.id));
          }
          await attach(board.ep.id, item.id);
        },
        accept ? 'Added to episode' : 'Passed',
      )
    )
      list.reload();
  }
  return (
    <div className="rd-picks">
      {producer.status === 'running' && <p>Grok is researching…</p>}
      {producer.status === 'retry' && <button onClick={producer.retry}>Research paused · Retry</button>}
      {producer.status === 'manual' && (
        <small>Use Grok tools to run a brief. Linked research goes to the crew queue.</small>
      )}
      <div className="rd-actions">
        {(['picks', 'requests', 'transfer'] as const).map((k, i) => (
          <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}>
            {['Picks', 'Requests', 'Grok tools'][i]}
          </button>
        ))}
      </div>
      {kind === 'picks' && (
        <>
          {list.error && <p role="alert">{list.error}</p>}
          {list.loading ? (
            <p>Checking for picks…</p>
          ) : visible.length === 0 ? (
            <p>{others ? 'No other ideas yet.' : 'No new Grok picks yet.'}</p>
          ) : (
            visible.slice(0, others ? 25 : 5).map((i) => (
              <div className="rd-pitch" key={i.id}>
                <small>
                  {i.quote && i.item_type === 'note' ? 'Opening quote' : isHistory(i) ? 'History' : 'Discussion'} ·{' '}
                  {i.highlight_count} stars
                </small>
                <h3>{i.title}</h3>
                <Story item={i} />
                <div className="rd-actions">
                  <button disabled={busy} className="rd-solid" onClick={() => decide(i, true)}>
                    {i.quote && i.item_type === 'note' ? 'Use quote' : 'Add to episode'}
                  </button>
                  <button
                    disabled={busy}
                    aria-pressed={i.highlighted_by.includes(dbUser)}
                    onClick={async () => {
                      if (await run(() => toggleStar(i, dbUser))) list.reload();
                    }}
                  >
                    ★ Vote
                  </button>
                  <button disabled={busy} onClick={() => decide(i, false)}>
                    Pass
                  </button>
                </div>
              </div>
            ))
          )}
          <button className="rd-action" onClick={() => setOthers(!others)}>
            {others ? 'Back to Grok’s picks' : 'Other saved ideas'}
          </button>
        </>
      )}
      {kind === 'requests' && (
        <>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run(() => ask(board.ep.id, null, question.trim()), 'Queued for Grok')) setQuestion('');
            }}
          >
            <input
              aria-label="Request for Grok"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about the episode…"
            />
            <button disabled={busy || !question.trim()} className="rd-solid">
              Queue request
            </button>
          </form>
          {jobs.map((j) => (
            <div key={j.id}>
              <Answer job={j} />
              {j.response && (
                <div className="rd-actions">
                  <button
                    disabled={busy}
                    onClick={() => run(() => addEntry(board, j.request.slice(0, 110), false, j.response!))}
                  >
                    Add as topic
                  </button>
                  {!board.items.some(isHistory) && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        run(() =>
                          addEntry(
                            board,
                            j.response!.split(/[.!?\n]/)[0].slice(0, 100) || 'History',
                            true,
                            j.response!,
                          ),
                        )
                      }
                    >
                      Use for history
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {kind === 'transfer' && (
        <>
          <p>Copy the brief to Grok, then paste its reply. Suggestions stay here until you add them.</p>
          <BriefGrokButton episodeId={board.ep.id} label="Copy brief" />
          <ApplyGrokReply
            episodeId={board.ep.id}
            onApplied={() => {
              list.reload();
              onChange();
            }}
          />
        </>
      )}
    </div>
  );
}
export async function toggleStar(item: ItemCard, user: string) {
  return get(
    item.highlighted_by.includes(user)
      ? db.from('item_highlights').delete().eq('item_id', item.id).eq('user_id', user)
      : db.from('item_highlights').insert({ item_id: item.id }),
  );
}
