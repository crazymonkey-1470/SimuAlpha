import { Breakdown, BreakdownText } from './Breakdown';
import { useState, type ReactNode } from 'react';
import { useApp, useLoad } from '../lib';
import type { ItemCard, QuoteCard, ResearchRequest } from '../types';
import { supabase as db } from '../supabase';
import { ask, detach, get, breakdownFor, isBreakdown, changeEpisode, type Board, type useProducer } from './data';
import { safeUrl } from './model';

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
      <small>{isBreakdown(job) ? 'Grok breakdown' : job.request}</small>
      {job.response ? (
        <>
          {isBreakdown(job) ? <BreakdownText text={job.response} /> : <p>{job.response}</p>}
          {(job.sources || []).map((url, i) => (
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
export function TopicDetails({
  board,
  item,
  run,
  busy,
  recording,
  producer,
}: Common & { item: ItemCard; recording: boolean; producer: ReturnType<typeof useProducer> }) {
  const { me, profiles } = useApp();
  const [mode, setMode] = useState<'note' | 'ask' | 'edit'>('note');
  const [note, setNote] = useState('');
  const [question, setQuestion] = useState('');
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary ?? '');
  const jobs = board.asks.filter((j) => j.item_id === item.id && (j.episode_id === board.ep.id || j.response));
  const research = breakdownFor(board, item.id);
  const starter = producer.plan?.discussion.find((d) => d.id === item.id)?.question;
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
      {starter && <p className="rd-question">{starter}</p>}
      {producer.plan?.discussion.some((d) => d.id === item.id && d.title && d.title !== item.title) && !recording && (
        <small>Original idea · {item.title}</small>
      )}
      <Story item={item} />
      {item.url && !recording && !research?.response && (
        <Breakdown ep={board.ep} item={item} job={research} busy={busy} run={run} producer={producer} />
      )}
      {jobs
        .filter((j) => (isBreakdown(j) ? j.id === research?.id && j.response : !recording || j.response))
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
        !starter &&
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
                confirm('Remove this from the whiteboard and episode list?') &&
                run(() => detach(board.ep.id, item.id), 'Removed from episode')
              }
              disabled={busy}
            >
              Remove
            </button>
          </div>
          {mode === 'ask' && producer.status === 'manual' && (
            <small>After queuing, use Organize with Grok in the Episode tab to include this question.</small>
          )}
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
export function QuoteDetails({
  board,
  run,
  busy,
  recording,
  producer,
}: Common & { recording: boolean; producer: ReturnType<typeof useProducer> }) {
  const [choose, setChoose] = useState(!board.quote && !producer.plan?.quote);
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
  const pick = producer.plan?.quote;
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
      ) : pick ? (
        <>
          <p className="rd-quote">“{pick.text}”</p>
          <small>{pick.author} · Grok suggestion</small>
          <Source url={pick.url} />
        </>
      ) : (
        <p>No opening quote selected.</p>
      )}
      {!recording && (
        <>
          {(q || pick) && (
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
            </>
          )}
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
