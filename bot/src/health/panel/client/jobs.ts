// The queue in Activity and the standing goals in Settings (docs/queue.md; decision 0156). Now: the running queued
// job with its live line and a Stop; Next: the waiting jobs with up / down / remove, Pause / Resume / Clear and the
// failure rule; the ended jobs are Activity's results (away.ts reads them here by id); the standing goals show their
// switch (a `!set`), target, last run and how they share the body with the queue. The Now strip and the preview read
// the queue too, so the `jobs` topic is joined from the start; without the stream the page polls GET /api/jobs while
// Activity or Settings shows. Every action is a chat command (POST /api/cmd), the one the game's chat takes.
import { JOBS_PATH, JOBS_POLL_MS, JOBS_TOPIC, type GoalView, type JobsSummary, type QueueJobView } from '../shared.ts';
import { applyDelta, type DeltaOp, type Json } from './delta.ts';
import { dur, why, type El } from './dom.ts';
import type { Page } from './page.ts';
import type { Views } from './views.ts';

/** The chat command that queues `cmd` (the map's, storage's and Bring's Queue buttons). */
export function queueLine(cmd: string): string {
  return `!queue add ${cmd.trim()}`;
}

export const ago = (ts: number | null): string => (ts ? `${dur(Math.max(0, Date.now() - ts) / 1000)} ago` : '');
export const took = (j: QueueJobView): string => (j.startedAt && j.endedAt ? ` in ${dur(Math.max(0, j.endedAt - j.startedAt) / 1000)}` : '');

/** `!goto 1 2 3 (by Steve, panel)`. */
export function jobTitle(j: QueueJobView): string {
  return `#${j.id} ${j.command}`;
}

/** Decision 0150: an ended job's line: why it ended so (and who stopped it), then its last reply when that says more. */
export function endText(j: QueueJobView): string {
  const by = j.endedBy && j.state !== 'done' ? ` (${j.endedBy})` : '';
  if (!j.why) return `${j.end ?? ''}${by}`;
  return `${j.why}${by}${j.end && j.end !== j.why ? ` · ${j.end}` : ''}`;
}

/** The goal's line under its name: target, relation, last run. */
export function goalText(g: GoalView): string {
  const parts: string[] = [];
  if (g.target) parts.push(g.target);
  if (g.relation === 'running') parts.push('running now');
  else if (g.relation === 'queue waits') parts.push('running: the queue waits for it');
  else if (g.relation === 'waits for the queue') parts.push('waits for the queue');
  if (g.notNow) parts.push(g.notNow); // Track CT1: a hostile holds the chore off
  if (!g.running && g.lastAt) parts.push(`last ${ago(g.lastAt)}${g.lastS !== null ? ` (${dur(g.lastS)})` : ''}${g.lastLine ? `: ${g.lastLine}` : ''}`);
  return parts.join(' · ');
}

export interface JobsView {
  /** The last summary (the strip, the preview, the tests). */
  summary(): JobsSummary | null;
  /** An ended queued job by id (Activity's results). */
  ended(id: number): QueueJobView | undefined;
  /** Called after every new summary. */
  onChange(fn: () => void): void;
}

export function setupJobs(page: Page, views: Views): JobsView {
  const { ui } = page;
  const env = ui.env;
  const el = (id: string): El => ui.need(id);
  let sum: JobsSummary | null = null;
  let pollT: unknown = 0;
  const fns: (() => void)[] = [];

  const send = (cmd: string): void => {
    void page.send(cmd, true).then(() => {
      if (!page.streaming()) refresh();
    });
  };
  el('jb-pause').addEventListener('click', () => send('!queue pause'));
  el('jb-resume').addEventListener('click', () => send('!queue resume'));
  el('jb-clear').addEventListener('click', () => page.preview({ title: 'Remove every waiting job', cmd: '!queue clear', danger: true }));
  const onfail = el('jb-onfail');
  onfail.addEventListener('change', () => send(`!queue onfail ${onfail.value === 'stop' ? 'stop' : 'next'}`));

  function button(label: string, aria: string, fn: () => void, cls = 'btn small'): El {
    const b = ui.el('button', cls, label);
    b.type = 'button';
    b.dataset.need = 'member';
    b.setAttribute('aria-label', aria);
    b.addEventListener('click', fn);
    return b;
  }
  function row(j: QueueJobView, pill: [string, string], extra: El[], end: string | null): El {
    const r = ui.el('div', 'jb');
    r.dataset.job = String(j.id);
    const h = ui.el('div', 'jbh');
    h.appendChild(ui.el('span', `pill ${pill[0]}`, pill[1]));
    h.appendChild(ui.el('b', 'grow', jobTitle(j)));
    for (const e of extra) h.appendChild(e);
    r.appendChild(h);
    if (end) r.appendChild(ui.el('div', 'end', end));
    return r;
  }

  function render(s: JobsSummary): void {
    const q = s.queue;
    if (!q) {
      ui.text('jb-state', s.on ? '' : '(no queue: the bot needs --walk)');
      return;
    }
    ui.text('jb-state', `${q.paused ? `paused (${q.why ?? 'paused'})` : q.waiting.length ? String(q.waiting.length) : ''}${!q.running && q.hold && q.waiting.length ? `: ${q.hold}` : ''}`);
    el('jb-pause').hidden = q.paused;
    el('jb-resume').hidden = !q.paused;
    el('jb-clear').disabled = q.waiting.length === 0;
    onfail.value = q.onFail;
    const run = el('jb-run');
    ui.clear(run);
    if (q.running) {
      const j = q.running;
      const t = j.tries && j.tries > 1 ? ` · try ${j.try ?? j.tries} of ${j.tries}` : '';
      const stop = button('Stop', `stop job ${j.id} (!queue remove ${j.id})`, () => page.preview({ title: `Stop job #${j.id}`, cmd: `!queue remove ${j.id}`, danger: true }), 'btn small danger');
      run.appendChild(row(j, ['run', 'running'], [stop], `${j.line ?? 'started'} · since ${ago(j.startedAt)} · added by ${j.by} (${j.via})${t}`));
    } else if (!page.last.job) run.appendChild(ui.el('div', 'muted small', q.paused ? `the queue is paused: ${q.why ?? 'paused'}` : 'nothing runs'));
    const wait = el('jb-wait');
    ui.clear(wait);
    q.waiting.forEach((j, i) => {
      const acts = [
        button('↑', `move job ${j.id} up`, () => send(`!queue move ${j.id} ${i}`)),
        button('↓', `move job ${j.id} down`, () => send(`!queue move ${j.id} ${i + 2}`)),
        button('×', `remove job ${j.id}`, () => send(`!queue remove ${j.id}`)),
      ];
      acts[0]!.disabled = i === 0;
      acts[1]!.disabled = i === q.waiting.length - 1;
      wait.appendChild(row(j, ['next', i === 0 ? 'next' : 'waits'], acts, `added by ${j.by} (${j.via}) ${ago(j.addedAt)}`));
    });
    if (!q.waiting.length) wait.appendChild(ui.el('div', 'muted small', 'nothing waits: Add to queue in any preview puts a job here'));
    const goals = el('jb-goals');
    ui.clear(goals);
    for (const g of s.goals) {
      const r = ui.el('div', 'jb');
      r.dataset.goal = g.id;
      const h = ui.el('div', 'jbh');
      const lab = ui.el('label', 'sw setctl');
      const box = ui.el('input');
      box.type = 'checkbox';
      box.checked = g.on;
      box.setAttribute('aria-label', `${g.label} (${g.setting})`);
      box.addEventListener('change', () => send(`!set ${g.setting} ${box.checked ? 'on' : 'off'}`));
      lab.appendChild(box);
      lab.appendChild(ui.el('span'));
      h.appendChild(ui.el('b', 'grow', `${g.label} `));
      h.appendChild(ui.el('code', 'muted small', g.setting));
      h.appendChild(lab);
      r.appendChild(h);
      const t = goalText(g);
      if (t) r.appendChild(ui.el('div', 'end', t));
      goals.appendChild(r);
    }
    if (!s.goals.length) goals.appendChild(ui.el('div', 'muted small', 'no standing goals'));
  }

  function take(s: JobsSummary): void {
    sum = s;
    render(s);
    for (const fn of fns) fn();
  }
  const refresh = (): void => {
    void env
      .fetch(JOBS_PATH, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`${JOBS_PATH} ${r.status}`);
        take((await r.json()) as JobsSummary);
      })
      .catch((e: unknown) => env.console.debug(`panel: jobs: ${why(e)}`));
  };
  const shown = (): boolean => views.shows('activity') || views.shows('settings');
  const poll = (): void => {
    env.clearTimeout(pollT);
    pollT = 0;
    if (!shown()) return;
    if (!page.streaming()) refresh();
    pollT = env.setTimeout(poll, JOBS_POLL_MS);
  };
  page.listen(JOBS_TOPIC, (data) => {
    const m = JSON.parse(data) as { snap?: JobsSummary; d?: DeltaOp[] };
    if (m.snap) take(m.snap);
    else if (m.d && sum) take(applyDelta(sum as unknown as Json, m.d) as unknown as JobsSummary);
  });
  views.on(() => {
    if (shown() && !pollT) poll(); // without the stream: GET /api/jobs now and every JOBS_POLL_MS
  });

  return { summary: () => sum, ended: (id) => sum?.queue?.ended.find((j) => j.id === id), onChange: (fn) => fns.push(fn) };
}
