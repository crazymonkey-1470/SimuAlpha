import { crew } from '../crew.js';
import { brief, instructions, readReply, planLabel, planRow, savedPlan } from '../../src/rundown/organize.js';

// All data is read and written with the requesting crew member's existing permissions.
export async function onRequestPost({ request, env }) {
  if (!env.XAI_API_KEY) return Response.json({ enabled: false });
  const db = await crew(request);
  if (!db) return new Response(null, { status: 403 });
  try {
    const { episode } = await request.json();
    if (!/^[a-f0-9-]{36}$/.test(episode)) return new Response(null, { status: 400 });
    const episodePath = 'episodes?id=eq.' + episode + '&status=eq.planning&select=id,title,quote_id';
    const itemsPath = 'item_cards?episode_ids=cs.{' + episode + '}&select=id,title,url,summary,topics';
    const jobsPath =
      'research_requests?status=eq.open&episode_id=eq.' +
      episode +
      '&select=id,item_id,request,status,episode_id&order=created_at.asc';
    const [episodes, items, jobs, plans] = await Promise.all([
      db(episodePath),
      db(itemsPath),
      db(jobsPath),
      db(
        'research_requests?episode_id=eq.' +
          episode +
          '&request=eq.' +
          encodeURIComponent(planLabel) +
          '&select=request,status,response,item_id&order=created_at.desc&limit=8',
      ),
    ]);
    if (!episodes.length) return new Response(null, { status: 409 });
    const input = brief(episodes[0], items, jobs);
    input.research = input.research.slice(0, 5);
    const existing = savedPlan(plans, input);
    if (!items.length || (existing && !input.research.length)) return Response.json({ enabled: true, refresh: true });
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.XAI_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: env.XAI_MODEL || 'grok-4.7',
        store: false,
        tools: [
          { type: 'web_search' },
          { type: 'x_search', enable_video_understanding: true, enable_image_understanding: true },
        ],
        input: [
          { role: 'system', content: instructions },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    });
    if (!response.ok) throw Error('Model unavailable');
    const result = await response.json();
    const text = result.output
      .flatMap((i) => i.content || [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text)
      .join('');
    const { plan, research } = readReply(text, input);
    const [current, now, pending] = await Promise.all([db(episodePath), db(itemsPath), db(jobsPath)]);
    if (!current.length) return new Response(null, { status: 409 });
    const latest = brief(current[0], now, pending);
    const answers = research.filter((a) => latest.research.some((j) => j.id === a.id));
    const report = answers.length ? await db('rpc/apply_grok_reply', { episode, reply: { research: answers } }) : {};
    if (!existing && latest.revision === input.revision) await db('research_requests', planRow(episode, plan, 'Grok'));
    const missing = input.research.some(
      (j) => latest.research.some((p) => p.id === j.id) && !answers.some((a) => a.id === j.id),
    );
    return Response.json({ enabled: true, refresh: true, failed: report.failed || Number(missing) });
  } catch {
    return Response.json({ error: 'Research still queued' }, { status: 502 });
  }
}
export function onRequestGet({ env }) {
  return Response.json({ enabled: !!env.XAI_API_KEY }, { headers: { 'cache-control': 'no-store' } });
}
