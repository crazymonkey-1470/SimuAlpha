import { crew } from '../crew.js';

// Fixed endpoints or exact public publishers only. No redirects, cookies or session forwarding.
const publishers = new Set([
  'apnews.com',
  'www.reuters.com',
  'www.bbc.com',
  'www.npr.org',
  'www.espn.com',
  'www.cnbc.com',
  'www.theguardian.com',
  'www.nytimes.com',
  'www.wsj.com',
  'www.foxnews.com',
  'www.cnn.com',
  'www.history.com',
  'www.instagram.com',
  'www.theatlantic.com',
  'www.youtube.com',
  'www.tiktok.com',
]);
export async function onRequestPost({ request }) {
  if (!(await crew(request))) return new Response(null, { status: 403 });
  try {
    const url = new URL((await request.json()).url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return Response.json({});
    const host = url.hostname.replace(/^(www|m)\./, '');
    const options = { redirect: 'error', signal: AbortSignal.timeout(4500) };
    const oembed = {
      'youtube.com': 'https://www.youtube.com/oembed?format=json&url=',
      'youtu.be': 'https://www.youtube.com/oembed?format=json&url=',
      'tiktok.com': 'https://www.tiktok.com/oembed?url=',
      'x.com': 'https://publish.twitter.com/oembed?url=',
      'twitter.com': 'https://publish.twitter.com/oembed?url=',
    }[host];
    if (typeof oembed === 'string') {
      const response = await fetch(oembed + encodeURIComponent(url.href), options);
      const data = await response.json();
      const title = data.title || data.html?.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]?.replace(/<[^>]+>/g, '');
      return Response.json({ title: title?.trim().slice(0, 180) });
    }
    if (!publishers.has(url.hostname)) return Response.json({});
    const response = await fetch(url, options);
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return Response.json({});
    let title = '',
      og = '';
    const stream = new HTMLRewriter()
      .on('meta[property="og:title"]', {
        element(e) {
          og = e.getAttribute('content') || '';
        },
      })
      .on('title', {
        text(t) {
          if (title.length < 220) title += t.text;
        },
      })
      .transform(response)
      .body.getReader();
    let bytes = 0;
    try {
      while (!og && bytes < 160000) {
        const { done, value } = await stream.read();
        if (done) break;
        bytes += value.length;
      }
    } finally {
      await stream.cancel();
    }
    const value = (og || title)
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .trim()
      .slice(0, 180);
    return Response.json({
      title: /^(just a moment|access denied|sign in|log in|instagram$)/i.test(value) ? undefined : value,
    });
  } catch {
    return Response.json({});
  }
}
