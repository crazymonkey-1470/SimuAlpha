import { episodeNumber, nextNumber } from './episodes.js';
import type { Episode, ItemCard, ItemType } from '../types';

export type Placement = { item_id: string; position: number | null; created_at: string };
export type Progress = { order: string[]; covered: string[] };

// A small, versioned suffix on the existing episode notes. Preserve the crew's text
// exactly and only write with an updated_at precondition. Removed after recording.
const marker = '\n\n<!-- true-adam-rundown-v1 ';
export function readNotes(raw: string | null): { notes: string | null; progress: Progress | null } {
  const start = raw?.lastIndexOf(marker) ?? -1;
  if (raw && start >= 0 && raw.endsWith(' -->')) {
    try {
      const v = JSON.parse(raw.slice(start + marker.length, -4));
      const ids = (a: unknown) =>
        Array.isArray(a) && a.every((x) => typeof x === 'string' && /^(?:[0-9a-f-]+|quote|history)$/.test(x));
      if (ids(v.order) && ids(v.covered))
        return { notes: raw.slice(0, start) || null, progress: { order: v.order, covered: v.covered } };
    } catch {
      /* Unrecognized text is a regular note. */
    }
  }
  return { notes: raw, progress: null };
}
export function writeNotes(notes: string | null, progress: Progress | null) {
  return progress ? (notes ?? '') + marker + JSON.stringify(progress) + ' -->' : notes;
}
export function nextEpisode(episodes: Episode[], number = nextNumber(episodes)) {
  return episodes
    .filter((e) => e.status === 'planning' && episodeNumber(e.title) === number)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0];
}
export function isHistory(i: ItemCard) {
  return i.topics.includes('history') && i.item_type !== 'guest_idea' && i.item_type !== 'fun_fact';
}
export function arrange(items: ItemCard[], links: Placement[], frozen?: string[], proposed: string[] = []) {
  const pos = new Map(links.map((l) => [l.item_id, l]));
  const rank = (id: string) => pos.get(id)?.position ?? Infinity;
  const time = (i: ItemCard) => pos.get(i.id)?.created_at ?? i.created_at;
  const byPosition = (a: ItemCard, b: ItemCard) =>
    rank(a.id) - rank(b.id) || time(a).localeCompare(time(b)) || a.id.localeCompare(b.id);
  const sorted = [...items].sort(byPosition);
  const history = sorted.find(isHistory);
  const topics = sorted.filter((i) => i !== history);
  const manual = topics.some((t) => Number.isFinite(rank(t.id)));
  const suggestion = new Map(proposed.map((id, i) => [id, i]));
  if (!manual)
    topics.sort(
      (a, b) =>
        b.highlight_count - a.highlight_count ||
        (suggestion.get(a.id) ?? Infinity) - (suggestion.get(b.id) ?? Infinity) ||
        byPosition(a, b),
    );
  if (frozen) {
    const fixed = new Map(frozen.map((id, i) => [id, i]));
    topics.sort((a, b) => (fixed.get(a.id) ?? Infinity) - (fixed.get(b.id) ?? Infinity) || byPosition(a, b));
  }
  return { history, topics, manual };
}
export function safeUrl(raw?: string | null) {
  try {
    const u = new URL(raw ?? '');
    if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u;
  } catch {
    /* simple text */
  }
}
export function parseEntry(raw: string) {
  const text = raw.trim();
  const match =
    text.match(/https?:\/\/[^\s<>]+/i)?.[0] ?? (/^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/\S*)?$/i.test(text) ? text : '');
  const base = match.replace(/[.,;!]+$/, '');
  const url = base && safeUrl(/^https?:/i.test(base) ? base : 'https://' + base);
  if (!url) return { title: text, item_type: 'topic_idea' as ItemType };
  const host = url.hostname.replace(/^(www|m)\./, '');
  const networks: [RegExp, string, ItemType][] = [
    [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube', 'video'],
    [/(^|\.)instagram\.com$/, 'Instagram', 'video'],
    [/(^|\.)(twitter|x)\.com$/, 'X', 'article'],
    [/(^|\.)tiktok\.com$/, 'TikTok', 'video'],
  ];
  const site = networks.find(([rx]) => rx.test(host));
  const source = site?.[1] ?? host;
  // Strip only sharing identifiers, keeping timestamps and the original content ID.
  if (site)
    for (const key of ['igsh', 'igshid', 'si', 'utm_source', 'utm_medium', 'utm_campaign'])
      url.searchParams.delete(key);
  if (source === 'X' && /\/status\/\d+/.test(url.pathname)) {
    url.searchParams.delete('s');
    url.searchParams.delete('t');
  }
  const caption = text.replace(match, '').trim();
  const path = url.pathname.split('/').filter(Boolean);
  let tail = path.at(-1) ?? '';
  try {
    tail = decodeURIComponent(tail);
  } catch {
    /* keep malformed escapes */
  }
  const slug = tail
    .replace(/\.(html?|aspx?)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  const title =
    caption ||
    (source === 'X' && path[1] === 'status'
      ? 'Post by @' + path[0]
      : !site && slug.split(' ').length >= 3
        ? slug[0].toUpperCase() + slug.slice(1)
        : source === 'YouTube'
          ? path[0] === 'shorts'
            ? 'YouTube Short'
            : 'YouTube video'
          : source === 'Instagram'
            ? path[0] === 'reel'
              ? 'Instagram Reel'
              : 'Instagram post'
            : source + (tail ? ' · ' + tail.slice(0, 32) : ''));
  return { title: title.slice(0, 240), item_type: site?.[2] ?? 'article', url: url.href, source, caption };
}

export function breakdownTitle(item: ItemCard, answer?: string | null) {
  const auto =
    item.source &&
    (item.title.startsWith(item.source + ' · ') ||
      /^(YouTube (Short|video)|Instagram (Reel|post)|Post by @\S+)$/.test(item.title));
  return (
    (auto &&
      answer
        ?.match(/^Title:\s*([^\n]+)/i)?.[1]
        .trim()
        .slice(0, 150)) ||
    item.title
  );
}
