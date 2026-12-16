import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase as db, errorText } from '../supabase';
import { today } from '../lib';
import type { ItemCard, Episode, ResearchRequest, QuoteCard, Comment } from '../types';
import { type Placement, type Progress, readNotes, writeNotes, nextEpisode, episodeTitle, parseEntry } from './model';

export async function get<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) {
  const { data, error } = await query;
  if (error) throw new Error(errorText(error));
  return data;
}
export type Board = {
  ep: Episode;
  items: ItemCard[];
  links: Placement[];
  quote: QuoteCard | null;
  asks: ResearchRequest[];
  comments: Comment[];
};
async function load() {
  const plans = (await get(db.from('episodes').select('*').eq('status', 'planning'))) as Episode[];
  const ep = nextEpisode(plans, today());
  if (!ep) return null;
  const [items, links, quote] = await Promise.all([
    get(db.from('item_cards').select('*').contains('episode_ids', [ep.id])) as Promise<ItemCard[]>,
    get(db.from('item_episodes').select('item_id,position,created_at').eq('episode_id', ep.id)) as Promise<Placement[]>,
    ep.quote_id ? get(db.from('quote_cards').select('*').eq('id', ep.quote_id).maybeSingle<QuoteCard>()) : null,
  ]);
  const ids = items.map((i) => i.id);
  const [asks, comments] = await Promise.all([
    get(
      db
        .from('research_requests')
        .select('*')
        .or('episode_id.eq.' + ep.id + (ids.length ? ',item_id.in.(' + ids.join(',') + ')' : ''))
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false }),
    ) as Promise<ResearchRequest[]>,
    ids.length
      ? (get(db.from('comments').select('*').in('item_id', ids).order('created_at')) as Promise<Comment[]>)
      : [],
  ]);
  return { ep, items, links, quote, asks, comments };
}
// Changes only invalidate our own authenticated reads. No crew content in broadcast messages.
export function useBoard() {
  const [board, setBoard] = useState<Board | null>();
  const [error, setError] = useState('');
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const data = await load();
      if (id === seq.current) {
        setBoard(data);
        setError('');
      }
    } catch (e) {
      if (id === seq.current) setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    let timer: number;
    const schedule = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(refresh, 180);
    };
    const channel = db.channel('rundown-updates');
    for (const table of ['episodes', 'item_episodes', 'item_highlights', 'items', 'research_requests', 'comments']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, schedule);
    }
    channel.subscribe();
    // Projects without Realtime publication still sync without configuration.
    const poll = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 12000);
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      seq.current++;
      clearTimeout(timer);
      clearInterval(poll);
      void db.removeChannel(channel);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [refresh]);
  return { board, refresh, error };
}
export async function changeEpisode(ep: Episode, fields: Partial<Episode>) {
  const row = await get(
    db
      .from('episodes')
      .update(fields)
      .eq('id', ep.id)
      .eq('status', 'planning')
      .eq('updated_at', ep.updated_at)
      .select('*')
      .maybeSingle<Episode>(),
  );
  if (!row) throw Error('Someone changed the episode. Check the latest list and try again.');
  return row;
}
export function setProgress(ep: Episode, progress: Progress | null) {
  return changeEpisode(ep, { notes: writeNotes(readNotes(ep.notes).notes, progress) });
}
export async function attach(ep: string, id: string) {
  const { error } = await db.from('item_episodes').insert({ episode_id: ep, item_id: id });
  if (error?.code === '23505') return false;
  if (error) throw Error(errorText(error));
  await get(db.from('items').update({ status: 'this_week' }).eq('id', id).in('status', ['inbox', 'archived']));
  return true;
}
export async function detach(ep: string, id: string) {
  await get(db.from('item_episodes').delete().eq('episode_id', ep).eq('item_id', id));
}
export async function ask(ep: string, item: string | null, request: string) {
  await get(
    db
      .from('research_requests')
      .insert({ kind: item ? 'deep_research' : 'other', episode_id: ep, item_id: item, request }),
  );
}
export const linkRequest =
  'Read this link. Start with a short subject line prefixed “Title:”. Summarize it in two sentences, check the main claim against primary sources, give a counterpoint and two questions for the hosts. Cite sources. If inaccessible, say so and do not guess.';
export async function addEntry(board: Board, text: string, history = false, summary?: string) {
  const entry = parseEntry(text);
  const { caption, ...fields } = entry;
  if (!entry.url && board.items.some((t) => t.title.trim().toLowerCase() === text.trim().toLowerCase()))
    return 'Already on the list';
  const result = await db.rpc('add_item', {
    ...fields,
    status: 'this_week',
    ...(summary ? { summary } : {}),
    ...(history ? { topics: ['history'], item_type: 'note' } : {}),
  });
  const duplicate = result.error?.code === '23505' && /^[a-f0-9-]{36}$/.test(result.error.details);
  if (result.error && !duplicate) throw Error(errorText(result.error));
  const id: string = duplicate ? result.error!.details : result.data;
  if (duplicate && history)
    throw Error('That link is already saved. Add a history title and put the link in the story.');
  if (!(await attach(board.ep.id, id))) return 'Already on the list';
  if (entry.url && !duplicate) {
    if (!caption) void improveTitle(id, entry.url, entry.title);
    try {
      await ask(board.ep.id, id, linkRequest);
    } catch {
      return 'Link saved. Open the topic to retry research.';
    }
  }
  return 'Added';
}
async function improveTitle(id: string, url: string, title: string) {
  try {
    const {
      data: { session },
    } = await db.auth.getSession();
    if (!session) return;
    const result = await fetch('./api/title', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + session.access_token,
        apikey: import.meta.env.VITE_TRUEADAM_SUPABASE_KEY,
      },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(6500),
    });
    if (!result.ok || !result.headers.get('content-type')?.includes('application/json')) return;
    const data = await result.json();
    if (typeof data.title === 'string' && data.title.trim())
      await db
        .from('items')
        .update({ title: data.title.slice(0, 180) })
        .eq('id', id)
        .eq('title', title);
  } catch {
    /* The URL and a readable fallback are already saved. */
  }
}
export async function start(previous?: Episode) {
  const plans = (await get(db.from('episodes').select('*').eq('status', 'planning'))) as Episode[];
  if (previous && !plans.some((p) => p.id === previous.id && p.updated_at === previous.updated_at))
    throw Error('Episode changed. Review the updated list before finishing.');
  const existing = nextEpisode(
    plans.filter((e) => e.id !== previous?.id),
    today(),
  );
  if (existing) return existing;
  const fields: Partial<Episode> = { title: episodeTitle(previous), quote_role: 'opener' };
  // Use the same successor ID on retry, including when two hosts finish together.
  if (previous) {
    const bytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode('true-adam-next:' + previous.id)),
    );
    bytes[6] = (bytes[6] & 15) | 80;
    bytes[8] = (bytes[8] & 63) | 128;
    fields.id = Array.from(bytes.slice(0, 16), (n) => n.toString(16).padStart(2, '0'))
      .join('')
      .replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
  }
  const result = await db.from('episodes').insert(fields).select('*').single<Episode>();
  if (result.error?.code === '23505' && fields.id)
    return (await get(db.from('episodes').select('*').eq('id', fields.id).eq('status', 'planning').single<Episode>()))!;
  if (result.error) throw Error(errorText(result.error));
  return result.data;
}
export async function finish(board: Board, carry: string[]) {
  const { ep, items } = board;
  if (carry.some((id) => !items.some((i) => i.id === id)))
    throw Error('A topic was removed. Cancel and review the updated list.');
  const before = await get(db.from('item_episodes').select('item_id').eq('episode_id', ep.id));
  if (
    before
      ?.map((i) => i.item_id)
      .sort()
      .join() !==
    items
      .map((i) => i.id)
      .sort()
      .join()
  )
    throw Error('The list changed. Review the topics before finishing.');
  const next = await start(ep);
  // Copy first. The existing database trigger marks all remaining attachments used.
  if (carry.length) {
    await get(
      db.from('item_episodes').upsert(
        carry.map((item_id) => ({ episode_id: next.id, item_id })),
        { onConflict: 'item_id,episode_id', ignoreDuplicates: true },
      ),
    );
    await get(db.from('item_episodes').delete().eq('episode_id', ep.id).in('item_id', carry));
  }
  const remaining = await get(db.from('item_episodes').select('item_id').eq('episode_id', ep.id));
  if (
    remaining
      ?.map((i) => i.item_id)
      .sort()
      .join() !==
    items
      .filter((i) => !carry.includes(i.id))
      .map((i) => i.id)
      .sort()
      .join()
  )
    throw Error('The list changed while finishing. Check it and try again.');
  await changeEpisode(ep, {
    status: 'recorded',
    recording_date: ep.recording_date || today(),
    notes: readNotes(ep.notes).notes,
    quote_role: 'opener',
    ...(ep.title === 'Next episode' ? { title: 'Episode · ' + (ep.recording_date || today()) } : {}),
  });
}

export function useProducer(board: Board | undefined | null, refresh: () => Promise<void>) {
  const [status, setStatus] = useState<'manual' | 'ready' | 'running' | 'retry'>('manual');
  const tried = useRef('');
  const id = board?.ep.id;
  const pending =
    board?.asks
      .filter((a) => a.status === 'open' && a.episode_id === id)
      .map((a) => a.id)
      .join(',') || '';
  useEffect(() => {
    let live = true;
    fetch('./api/grok', { cache: 'no-store' })
      .then(async (res) => {
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const enabled = (await res.json()).enabled;
          if (enabled && live) setStatus('ready');
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const day = today();
  useEffect(() => {
    if (!id || status !== 'ready') return;
    const key = id + ':' + day + ':' + pending;
    if (tried.current === key) return;
    tried.current = key;
    setStatus('running');
    (async () => {
      try {
        const {
          data: { session },
        } = await db.auth.getSession();
        if (!session) throw Error();
        const result = await fetch('./api/grok', {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + session.access_token,
            apikey: import.meta.env.VITE_TRUEADAM_SUPABASE_KEY,
          },
          body: JSON.stringify({ episode: id }),
        });
        if (!result.ok) throw Error();
        const report = await result.json();
        if (report.saved) await refresh();
        setStatus(report.failed ? 'retry' : 'ready');
      } catch {
        setStatus('retry');
      }
    })();
  }, [id, pending, status, day, refresh]);
  return {
    status,
    retry: () => {
      tried.current = '';
      setStatus('ready');
    },
  };
}
