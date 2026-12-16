import { crew } from '../crew.js';
import { instructions, suggestionsOnly } from '../../src/rundown/pitches.js';

// Optional, invocation by an active crew member only. No scheduled privileged database access.
export async function onRequestPost({ request, env }) {
  if (!env.XAI_API_KEY) return Response.json({ enabled: false });
  const db = await crew(request);
  if (!db) return new Response(null, { status: 403 });
  try {
    const { episode } = await request.json();
    if (!/^[a-f0-9-]{36}$/.test(episode)) return new Response(null, { status: 400 });
    const [plans, queue, recent] = await Promise.all([
      db('episodes?id=eq.' + episode + '&status=eq.planning&select=id,quote_id'),
      db('research_queue?status=eq.open&episode_id=eq.' + episode + '&select=id,request,item_title,item_url&limit=5'),
      db('items?grok_pick=eq.true&select=created_at,title,item_type,quote&order=created_at.desc&limit=30'),
    ]);
    if (!plans.length) return new Response(null, { status: 409 });
    const picks = !recent.some((i) => Date.now() - Date.parse(i.created_at) < 86400000);
    if (!picks && !queue.length) return Response.json({ enabled: true });
    const brief = await db('rpc/grok_brief', { episode });
    const openers =
      picks && !recent.some((i) => i.item_type === 'note' && Date.now() - Date.parse(i.created_at) < 604800000);
    const input = {
      date: brief.today,
      requestPicks: picks,
      requestOpeners: openers,
      research: queue,
      discussion: brief.episode?.items?.map((i) => ({ title: i.title, stars: i.stars })),
      recent: recent.map((i) => i.title),
      news: picks ? JSON.stringify(brief.news ?? []).slice(0, 16000) : undefined,
    };
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.XAI_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: env.XAI_MODEL || 'grok-4.7',
        store: false,
        tools: [{ type: 'web_search' }, { type: 'x_search' }],
        input: [
          {
            role: 'system',
            content:
              instructions +
              ' Return only JSON in this format: {"items":[{"title":"","url":"","source":"","summary":"","talking_points":[],"topics":[],"type":"article"}],"research":[{"id":"","answer":"","sources":[]}],"quote":{"text":"","author":"","source":"","source_url":""}}. Omit unrequested sections.',
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    });
    if (!response.ok) throw Error('Model unavailable');
    const result = await response.json();
    const text = result.output.flatMap((i) => i.content || []).find((c) => c.type === 'output_text')?.text || '';
    const reply = suggestionsOnly(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
    // Model output may only propose inbox items and answer the requests actually fetched.
    const safeLink = (s) => typeof s === 'string' && /^https?:\/\/[^\s]+$/i.test(s);
    const items = picks
      ? reply.items
          .filter((i) => safeLink(i.url) && !recent.some((r) => r.title === i.title))
          .slice(0, 5)
          .map((i) => ({
            title: i.title.slice(0, 200),
            url: i.url,
            source: i.source,
            summary: i.summary,
            talking_points: i.talking_points,
            quote: i.quote,
            topics: i.topics?.includes('history') ? ['history'] : [],
            type: i.type === 'note' ? 'note' : 'article',
            status: 'inbox',
            attach: false,
          }))
      : [];
    const pending = await db('research_queue?episode_id=eq.' + episode + '&status=eq.open&select=id');
    const research = (reply.research ?? [])
      .filter(
        (a) => pending.some((j) => j.id === a.id) && queue.some((j) => j.id === a.id) && typeof a.answer === 'string',
      )
      .map((a) => ({ id: a.id, answer: a.answer, sources: (a.sources || []).filter(safeLink) }));
    const report = await db('rpc/apply_grok_reply', { episode, reply: { items, research } });
    return Response.json({ enabled: true, saved: report.saved, failed: report.failed });
  } catch {
    return Response.json({ error: 'Research still queued' }, { status: 502 });
  }
}

export function onRequestGet({ env }) {
  return Response.json({ enabled: !!env.XAI_API_KEY }, { headers: { 'cache-control': 'no-store' } });
}
