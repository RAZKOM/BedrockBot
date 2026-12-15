// Track DG7 (docs/panel.md "Designs", decision 0170 addendum 6): a design call you can follow, and an owner's design
// action that says how it went. The card at the top of the Designs screen while a call runs: what is being designed
// (the design's name for a change), the words asked, the model and the round, the time (counted here between the
// topic's messages), what the call does (`thinking`: nothing streams; `writing`: about how many tokens of its answer have
// come) and an owner's Cancel (`!design cancel`; what the call spent is still paid, and its end line says it). An
// action (`!design change`, `!design turn`) is sent once: its inputs wait while it goes, the line under the change box
// says it was sent (the card follows the call), done (a turn's new version) or not done and why (too long for the
// panel's command, not an owner, the month's budget, no such design), and the words stay until the bot took them.
import { commandMax, type DesignsSummary } from '../shared.ts';
import { dur, nice, type El } from './dom.ts';
import type { Page } from './page.ts';
import { num } from './bom.ts';

export interface DesignRun {
  /** Draw the card from the summary's call in flight (`got`: when that summary came). */
  card(b: DesignsSummary['busy'], got: number): void;
  /** Send an owner's design command once; `input` is cleared when the bot took it. */
  act(cmd: string, input: El | null): Promise<void>;
  /** The line under the change box (bad: a refusal; empty: hidden). */
  note(t: string, bad?: boolean): void;
}

/** The inputs that wait while an action goes. */
const WAITS = ['dg-words', 'dg-chgo', 'dg-turn90', 'dg-turn180', 'dg-turn270'];

/** `the 1 200 tokens`: what the call does now. */
export function doingText(b: NonNullable<DesignsSummary['busy']>): string {
  return b.phase === 'writing' ? `writing: about ${num(b.tokens)} tokens so far` : b.phase === 'thinking' ? 'thinking (nothing comes until it writes)' : 'asking';
}

export function createRun(page: Page): DesignRun {
  const { ui } = page;
  const el = (id: string): El => ui.need(id);
  const msg = el('dg-chmsg');
  let sending = false;
  let cancelling = false;
  let shown: DesignsSummary['busy'] = null;
  let at = 0;

  const note = (t: string, bad = false): void => {
    msg.textContent = t;
    msg.hidden = !t;
    msg.classList.toggle('bad', bad);
  };
  const waiting = (on: boolean): void => {
    sending = on;
    for (const id of WAITS) el(id).disabled = on;
  };

  function card(b: DesignsSummary['busy'], got: number): void {
    shown = b;
    at = got;
    const e = el('dg-busy');
    e.hidden = !b;
    if (!b) {
      cancelling = false;
      return;
    }
    const secs = b.secs + Math.max(0, Math.round((Date.now() - at) / 1000));
    const what = b.kind === 'change' ? `a new version of ${nice(b.name ?? '')}` : b.kind === 'from' ? `a copy of ${nice(b.name ?? '')}` : b.kind === 'bridge' ? `a bridge of ${nice(b.name ?? '')}` : 'a design';
    ui.text('dg-rtitle', `Designing ${what}`);
    ui.text('dg-rwords', `"${b.words}"`);
    ui.text('dg-rfacts', `${b.model ? `${b.model}, ` : ''}${b.round ? `repair round ${b.round}` : 'round 1'}, ${dur(secs)}; ${doingText(b)}`);
    const cb = el('dg-rcancel');
    cb.disabled = cancelling;
    cb.textContent = cancelling ? 'Cancelling ...' : 'Cancel';
  }

  el('dg-rcancel').addEventListener('click', () => {
    if (cancelling || !shown) return;
    cancelling = true;
    card(shown, at);
    void page.run('!design cancel').then((r) => {
      if (!r.ok) {
        cancelling = false;
        note(`Not cancelled: ${r.text.replace(/^design:\s*/, '')}`, true);
      }
      card(shown, at);
    });
  });

  async function act(cmd: string, input: El | null): Promise<void> {
    if (sending) return;
    const max = commandMax(cmd);
    if (cmd.length > max) return note(`Too long by ${cmd.length - max} characters: say it in fewer words.`, true);
    waiting(true);
    note('Sending ...');
    const r = await page.run(cmd);
    waiting(false);
    const first = r.text.split('\n')[0] ?? '';
    const started = r.ok && /^designing\b/.test(first);
    const done = r.ok && /^design \S+ v\d+ \(from v\d+\)/.test(first);
    if ((started || done) && input) input.value = '';
    if (started) note(`Sent: ${first.replace(/ \(about a minute.*$/, '')}. The card at the top follows it.`);
    else if (done) note(r.text);
    else note(`Not done: ${r.text.replace(/^design:\s*/, '') || 'no answer'}`, true);
  }

  return { card, act, note };
}
