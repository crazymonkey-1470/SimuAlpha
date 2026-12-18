import { brief, readReply, savedPlan, planRow } from '../src/rundown/organize.js';
import { renameEpisode, episodeNumber, nextNumber } from '../src/rundown/episodes.js';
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
test('numbered prep starts at 3 and only advances when recorded', () => {
  const eps = [
    { title: 'Episode 1', status: 'recorded' },
    { title: 'Episode 2', status: 'planning' },
    { title: 'Draft', status: 'planning' },
    { title: 'Episode 4', status: 'planning' },
    { title: 'True Adam Podcast - Ep. #003 — Christmas', status: 'planning', created_at: '2026-12-02', id: 'first' },
    { title: 'Episode 3', status: 'planning', created_at: '2026-12-03', id: 'second' },
  ];
  assert.equal(nextNumber([]), 3);
  assert.equal(nextEpisode(eps.slice(0, 4)), undefined);
  assert.equal(nextEpisode(eps).id, 'first');
  assert.equal(renameEpisode('Episode 3', 'Episode 5 - Family'), 'Episode 3 — Family');
  assert.equal(episodeNumber('Episode 31'), 31);
  eps[4].status = 'recorded';
  assert.equal(nextEpisode(eps).title, 'Episode 4');
  eps[3].status = 'published';
  assert.equal(nextNumber(eps), 5);
});
test('link sharing cleans tracking and preserves content and captions', () => {
  assert.equal(parseEntry('https://youtu.be/test?t=65&si=share').url, 'https://youtu.be/test?t=65');
  assert.equal(parseEntry('https://instagram.com/reel/123/?igsh=track').url, 'https://instagram.com/reel/123/');
  assert.equal(
    parseEntry('Look at this https://x.com/user/status/123?s=20&t=test').url,
    'https://x.com/user/status/123',
  );
  assert.equal(parseEntry('https://youtube.com.example/test').source, 'youtube.com.example');
});
test('Grok proposes the flow, with votes, manual order and recording respected', () => {
  const items = ['1', '2', '3'].map((id) => ({
    id,
    title: id,
    topics: [],
    highlight_count: id === '2' ? 1 : 0,
    created_at: id,
  }));
  const input = brief({ id: 'e', title: 'Episode 3' }, items, []);
  const data = {
    revision: input.revision,
    discussion: [{ id: '3' }, { id: '3' }, { id: '1' }, { id: '2' }, { id: 'alien' }],
    quote: { text: 'No source', author: 'Test', url: 'javascript:alert(1)' },
    history: { title: 'A story', text: 'Once', url: 'https://example.org/' },
    attach: ['3'],
  };
  const { plan } = readReply(JSON.stringify(data), input);
  assert.equal(plan.quote, null);
  assert.equal(plan.history.title, 'A story');
  assert.equal(plan.attach, undefined);
  const ids = plan.discussion.map((x) => x.id);
  assert.deepEqual(ids, ['3', '1', '2']);
  const flow = (links, order) => arrange(items, links, order, ids).topics.map((x) => x.id);
  assert.deepEqual(flow([]), ['2', '3', '1']);
  assert.deepEqual(flow([{ item_id: '1', position: 1 }]), ['1', '2', '3']);
  assert.deepEqual(flow([], ['3', '2', '1']), ['3', '2', '1']);
  assert.throws(() => readReply(JSON.stringify({ ...data, discussion: [{ id: '1' }] }), input));
  const row = planRow('e', plan, 'Grok');
  assert.deepEqual(savedPlan([row], input), plan);
  items[0].title = 'New idea';
  assert.equal(savedPlan([row], brief({ id: 'e', title: 'Episode 3' }, items, [])), null);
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
  let saved, stored;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/is_member')) return Response.json(true);
    if (url.includes('episodes?')) return Response.json([{ id: episode, title: 'Episode 3' }]);
    if (url.includes('item_cards?'))
      return Response.json([
        { id: 'a', title: 'An idea', topics: [], url: 'https://example.org/article', added_by_name: 'PRIVATE' },
      ]);
    if (url.includes('research_requests?status='))
      return Response.json([
        { id: 'expected', status: 'open', episode_id: episode, item_id: 'a', request: 'Summarize' },
        { id: 'extra', status: 'open', episode_id: episode, item_id: 'removed' },
      ]);
    if (url.includes('research_requests?episode_id')) return Response.json([]);
    if (url.endsWith('/research_requests')) {
      stored = JSON.parse(options.body);
      return Response.json([stored]);
    }
    if (url.startsWith('https://api.x.ai/')) {
      assert.ok(!JSON.stringify(options).includes('private-session'));
      assert.ok(!options.body.includes('PRIVATE'));
      const input = JSON.parse(JSON.parse(options.body).input[1].content);
      assert.deepEqual(input.episode, { preparing: 'Episode 3', completedThrough: 'Episode 2' });
      assert.equal(input.ideas[0].url, 'https://example.org/article');
      assert.equal(input.research.length, 1);
      const text = JSON.stringify({
        revision: input.revision,
        discussion: [{ id: 'a', question: 'Why?' }],
        items: [{ title: 'A', url: 'https://example.org', attach: true }],
        attach: ['b'],
        research: [
          { id: 'expected', answer: 'yes', sources: ['https://example.org/', 'javascript:alert(0)'] },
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
  assert.equal(saved.reply.items, undefined);
  assert.deepEqual(saved.reply.research[0].sources, ['https://example.org/']);
  assert.equal(stored.episode_id, episode);
  assert.equal(JSON.parse(stored.response).discussion[0].question, 'Why?');
  assert.equal(saved.reply.attach, undefined);
});
