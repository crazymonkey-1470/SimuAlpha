import { useState } from 'react';
import { copyText } from '../lib';
import { supabase as db } from '../supabase';
import { planRow, readReply, instructions } from './organize.js';
import { get, type Board, type useProducer } from './data';
import type { Run } from './Details';

export function Organizer({
  board,
  producer,
  busy,
  run,
}: {
  board: Board;
  producer: ReturnType<typeof useProducer>;
  busy: boolean;
  run: Run;
}) {
  const { plan, input, status } = producer;
  const [reply, setReply] = useState('');
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!board.items.length) return null;
  const ready = plan && !input.research.length;
  if (status === 'retry' && !ready)
    return (
      <button className="rd-action" onClick={producer.retry}>
        Retry Grok
      </button>
    );
  if (status !== 'manual')
    return (
      <small role="status">
        {ready ? 'Organized by Grok' : status === 'running' ? 'Grok is organizing the board…' : 'Waiting for Grok…'}
      </small>
    );
  async function apply() {
    const result = readReply(reply, input);
    if (result.research.length) {
      const report = await get(
        db.rpc('apply_grok_reply', { episode: board.ep.id, reply: { research: result.research } }),
      );
      if (report?.failed) throw Error('Some research could not be saved. Review the board and try again.');
    }
    await get(db.from('research_requests').insert(planRow(board.ep.id, result.plan, 'Grok (pasted)')));
    setReply('');
    setCopied(null);
    return result.research.length < input.research.length
      ? 'Order saved. Some questions are still open.'
      : 'Episode organized';
  }
  return (
    <details className="rd-organize">
      <summary>{ready ? 'Organized with Grok' : 'Organize with Grok'}</summary>
      <div className="rd-manual">
        <small>
          Automatic Grok is off. Copy the board into Grok, then paste its full reply here to share the order, questions
          and link breakdowns.
        </small>
        <div className="rd-actions">
          <button
            className="rd-action"
            onClick={async () => setCopied(await copyText(instructions + '\n\n' + JSON.stringify(input)))}
          >
            {copied ? 'Copied ✓' : 'Copy board prompt'}
          </button>
          <a href="https://grok.com/" target="_blank" rel="noopener noreferrer">
            Open Grok ↗
          </a>
        </div>
        {copied === false && (
          <textarea
            readOnly
            onFocus={(e) => e.target.select()}
            aria-label="Board prompt"
            value={instructions + '\n\n' + JSON.stringify(input)}
          />
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const details = e.currentTarget.closest('details');
            void run(apply).then((ok) => {
              if (ok && details) details.open = false;
            });
          }}
        >
          <textarea
            rows={3}
            aria-label="Episode plan"
            value={reply}
            placeholder="Paste Grok’s full reply"
            onChange={(e) => setReply(e.target.value)}
          />
          <button disabled={busy || !reply.trim()} className="rd-solid">
            Apply to episode
          </button>
        </form>
      </div>
    </details>
  );
}
