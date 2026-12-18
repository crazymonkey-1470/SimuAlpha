import { useEffect, useRef, useState } from 'react';
import { parseEntry } from './model';
import { addEntry, type Board, type useProducer } from './data';
import type { Run } from './Details';

export function SourceMark({ name }: { name: string }) {
  if (name === 'YouTube')
    return (
      <svg width="19" height="15" viewBox="0 0 20 15" aria-hidden="true">
        <rect y=".5" width="20" height="14" rx="4" fill="#d92322" />
        <path d="M8 4.4v6.2l5.4-3.1z" fill="white" />
      </svg>
    );
  if (name === 'Instagram')
    return (
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="#bb365d" strokeWidth="2.1" aria-hidden="true">
        <rect x="1.5" y="1.5" width="17" height="17" rx="5" />
        <circle cx="10" cy="10" r="4" />
        <circle cx="15.1" cy="4.9" r=".25" />
      </svg>
    );
  if (name === 'X')
    return (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          d="M1 1h5.8L11 7l5.2-6h2.4L12 8.5 19.5 19h-5.8l-4.8-6.7L3 19H.6l7.2-8.2L1 1zm3 1.6L14.6 17.4h1.9L6 2.6z"
          fillRule="evenodd"
        />
      </svg>
    );
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <path d="m9 15 6-6m-5 0 4-4a4.3 4.3 0 0 1 6 6l-4 4m-2 0-4 4a4.3 4.3 0 0 1-6-6l4-4" />
    </svg>
  );
}

export function LinkBox({
  board,
  run,
  busy,
  shared,
  producer,
  onAdded,
}: {
  board: Board;
  run: Run;
  busy: boolean;
  shared: string;
  producer: ReturnType<typeof useProducer>;
  onAdded: (id: string) => void;
}) {
  const [text, setText] = useState(shared);
  const input = useRef<HTMLInputElement>(null);
  const entry = parseEntry(text);
  useEffect(() => {
    if (shared) {
      setText(shared);
      input.current?.focus();
    }
  }, [shared]);
  return (
    <div className="rd-add">
      <form
        className="rd-entry"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim() || busy) return;
          let saved = '';
          if (
            await run(() =>
              addEntry(board, text.trim(), false, undefined, (id) => {
                saved = id;
              }),
            )
          ) {
            setText('');
            input.current?.blur();
            if (shared) window.location.hash = '/';
            onAdded(saved);
          }
        }}
      >
        <SourceMark name={entry.source || ''} />
        <input
          ref={input}
          aria-label="Link or topic"
          placeholder="Paste a link or type an idea"
          value={text}
          readOnly={busy}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="done"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
        />
        <button className="rd-solid" type="submit" disabled={busy || !text.trim()}>
          Add
        </button>
      </form>
      <div className="rd-hint" aria-live="polite">
        {entry.url ? (
          <span>
            {entry.source} ·{' '}
            {producer.status === 'manual'
              ? 'Save now, then copy the Grok prompt.'
              : producer.status === 'checking'
                ? 'Add to the discussion'
                : 'Add and request a Grok breakdown.'}
          </span>
        ) : (
          ['YouTube', 'Instagram', 'X'].map((name) => (
            <span key={name}>
              <SourceMark name={name} />
              {name === 'X' ? <span className="rd-sr">X</span> : name}
            </span>
          ))
        )}
      </div>
    </div>
  );
}
