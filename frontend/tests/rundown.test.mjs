import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrange, nextEpisode, parseEntry, readNotes, writeNotes, safeUrl } from '../src/rundown/model.ts';
import { suggestionsOnly } from '../src/rundown/pitches.js';
import { onRequestPost as run } from '../functions/api/grok.js';
import { onRequestPost as title } from '../functions/api/title.js';

test('items with or without links are discussion subjects', () => {
  assert.deepEqual(parseEntry('  Ask Mike  '), { title: 'Ask Mike', item_type: 'topic_idea' });
  assert.equal(parseEntry('youtu.be/abc').source, 'YouTube');
  assert.equal(parseEntry('A clip for Stew https://instagram.com/reel/test').title, 'A clip for Stew');
  assert.equal(parseEntry('https://site.example/why-this-matters').title, 'Why this matters');
  assert.equal(parseEntry('https://x.com/user/status/123').title, 'Post by @user');
  assert.equal(safeUrl('javascript:alert(0)'), undefined);
  assert.equal(safeUrl('https://user:pass@example.com'), undefined);
});
test('votes sort, manual order wins, recording order stays steady, history leads', () => {
  const items = [1, 2, 3, 4].map((n) => ({
    id: String(n),
    created_at: 'today',
    topics: n === 2 ? ['history'] : [],
    highlight_count: n,
  }));
  const ids = (links = [], frozen) => arrange(items, links, frozen).topics.map((t) => t.id);
  assert.equal(arrange(items, []).history.id, '2');
  assert.deepEqual(ids(), ['4', '3', '1']);
  assert.deepEqual(
    ids([
      { item_id: '1', position: 1, created_at: 'today' },
      { item_id: '4', position: 2, created_at: 'today' },
    ]),
    ['1', '4', '3'],
  );
  assert.deepEqual(ids([], ['3', '1']), ['3', '1', '4']);
});
test('recorded episodes never receive new items', () => {
  const eps = [
    { id: 'c', status: 'recorded' },
    { id: 'b', recording_date: '2026-12-18', status: 'planning' },
    { id: 'a', recording_date: '2026-12-17', status: 'planning' },
  ];
  assert.equal(nextEpisode(eps, '2026-12-16').id, 'a');
  assert.equal(nextEpisode(eps.slice(0, 1), '2026-12-16'), undefined);
});
test('recording progress round trips without replacing notes', () => {
  const progress = { order: ['a', 'b'], covered: ['quote', 'history', 'b'] };
  for (const notes of [null, 'Meeting at 5\n', '<!-- special -->']) {
    const parsed = readNotes(writeNotes(notes, progress));
    assert.deepEqual(parsed, { notes, progress });
    assert.equal(writeNotes(parsed.notes, null), notes);
  }
  assert.equal(readNotes('x\n\n<!-- true-adam-rundown-v1 invalid -->').progress, null);
});
test('an older Grok reply cannot change the lineup or opening quote', () => {
  const reply = suggestionsOnly({
    items: [{ title: 'News', attach: true, status: 'this_week' }],
    attach: ['id'],
    nominate: ['id'],
    quote: { text: 'Test quote', author: 'Test' },
    research: [{ id: '1' }],
  });
  assert.equal(reply.items.length, 2);
  assert.ok(reply.items.every((i) => i.status === 'inbox' && !i.attach));
  assert.ok(!reply.quote && !reply.attach && !reply.nominate);
  assert.equal(reply.research.length, 1);
});
test('no configured model or no crew session causes no external calls', async () => {
  const request = new Request('https://example.org');
  assert.deepEqual(await (await run({ request, env: {} })).json(), { enabled: false });
  assert.equal((await run({ request, env: { XAI_API_KEY: 'test' } })).status, 403);
  assert.equal((await title({ request })).status, 403);
});
test('title lookup does not follow arbitrary user-supplied hosts', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(true));
  const request = new Request('https://example.org', {
    method: 'POST',
    headers: { authorization: 'Bearer test', apikey: 'public' },
    body: JSON.stringify({ url: 'https://unknown.example/test' }),
  });
  assert.deepEqual(await (await title({ request })).json(), {});
  assert.equal(fetch.mock.callCount(), 1);
});
test('automated research cannot attach pitches or answer unrelated requests', async (t) => {
  const episode = '11111111-2222-3333-4444-555555555555';
  let saved;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/is_member')) return Response.json(true);
    if (url.includes('episodes?')) return Response.json([{ id: episode }]);
    if (url.includes('research_queue?')) return Response.json([{ id: 'expected' }]);
    if (url.includes('items?')) return Response.json([]);
    if (url.endsWith('/grok_brief')) return Response.json({ today: 'today', news: [], episode: { items: [] } });
    if (url.startsWith('https://api.x.ai/')) {
      assert.ok(!JSON.stringify(options).includes('private-session'));
      const text = JSON.stringify({
        items: [{ title: 'A', url: 'https://example.org', attach: true }],
        attach: ['b'],
        research: [
          { id: 'expected', answer: 'yes' },
          { id: 'extra', answer: 'no' },
        ],
      });
      return Response.json({ output: [{ content: [{ type: 'output_text', text }] }] });
    }
    if (url.endsWith('/apply_grok_reply')) {
      saved = JSON.parse(options.body);
      return Response.json({ saved: 2, failed: 0 });
    }
    throw Error('Unexpected query');
  });
  const request = new Request('https://example.org', {
    method: 'POST',
    headers: { authorization: 'Bearer private-session', apikey: 'public' },
    body: JSON.stringify({ episode }),
  });
  assert.equal((await run({ request, env: { XAI_API_KEY: 'test' } })).status, 200);
  assert.deepEqual(
    saved.reply.research.map((a) => a.id),
    ['expected'],
  );
  assert.equal(saved.reply.items[0].attach, false);
  assert.equal(saved.reply.attach, undefined);
});
