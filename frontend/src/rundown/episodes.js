// The crew recorded the first two episodes before adopting the numbered rundown.
// Planning rows (including future drafts) are never evidence of a recording.
const completedBeforeLaunch = 2;
const prefix =
  /^(?:(?:the )?true adam(?: podcast)?\s*[-·:–—]?\s*)?(?:ep(?:isode)?\.?\s*#?\s*|#)0*(\d{1,4})\b\s*[-·:–—]?\s*/i;

export function episodeNumber(title) {
  return Number(title?.trim().match(prefix)?.[1]) || 0;
}
export function subtitle(title) {
  return title.trim().replace(prefix, '').trim();
}
export function nextNumber(episodes) {
  return (
    1 +
    episodes.reduce(
      (last, e) =>
        e.status === 'recorded' || e.status === 'published' ? Math.max(last, episodeNumber(e.title)) : last,
      completedBeforeLaunch,
    )
  );
}
export function episodeContext(title) {
  const n = episodeNumber(title);
  return n ? { preparing: 'Episode ' + n, completedThrough: 'Episode ' + (n - 1) } : { preparing: title };
}

export function renameEpisode(original, edit) {
  const n = episodeNumber(original);
  if (!n || original === edit.trim()) return edit.trim() || original;
  const label = subtitle(edit);
  return 'Episode ' + n + (label ? ' — ' + label : '');
}
