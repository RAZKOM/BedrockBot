// Activity's record (decision 0116, docs/away.md; decision 0156 put it in the dock's Activity tab): what the bot did
// in a window (GET /api/timeline, grouped by job; the time between jobs is "by itself"), each ended job with its
// result chip (decision 0150: done, partly done with a bar, failed, cancelled; stopped by the watchdog: stalled),
// its tries (decision 0153), why it ended and a Retry; the detail level (quiet, normal, verbose, debug) sets how many
// lines a job shows; the summary line; the questions the bot asks (a card with the choices and a countdown: a tap
// sends `!answer <id> <choice>`); the notes (notify.ts makes them notifications). The state's `away` block reaches
// every tab (stream or poll, a hidden tab too): the Activity tab's count and the tab's title say what waits.
import { AWAY_REFRESH_MS, SEEN_KEY, TIMELINE_PATH, type AskView, type Note, type PanelAway, type QueueJobView, type Timeline, type TimelineGroup } from '../shared.ts';
import { dur, why, type El } from './dom.ts';
import { ago, endText, jobTitle, took, type JobsView } from './jobs.ts';
import type { Lite, Page } from './page.ts';
import type { Views } from './views.ts';

/** `1 min 40 s left, then: next` (the card's countdown). */
export function askLeft(v: AskView, now: number): string {
  const s = Math.max(0, Math.round((v.until - now) / 1000));
  const t = s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${t} left, then: ${v.default}`;
}

/** The chat line a choice sends. */
export const answerLine = (v: AskView, choice: string): string => `!answer ${v.id} ${choice}`;

/** `14:00` of an hour group in the page's zone (tzMin east of UTC). */
export function hourLabel(ms: number, tzMin: number): string {
  const d = new Date(ms + tzMin * 60_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** The summary line over the window (`while away 3 h 12 min: 5 jobs done, ...`). */
export function summaryText(t: Timeline, mode: 'look' | 'hours', firstLook: boolean, now: number): string {
  const span = dur(Math.max(0, now - t.since) / 1000);
  const head = mode === 'look' && !firstLook ? `while away ${span}` : `in the last ${span}${firstLook ? ' (the first look from this browser)' : ''}`;
  return `${head}: ${t.line}${t.truncated ? ' (more events than were read: counts are at least)' : ''}`;
}

/** Decision 0150 / 0156: the result chip of an ended job ([class, words]); the watchdog's stop is a failed job shown as stalled. */
export function resultOf(state: string | null | undefined, endedBy?: string | null): [string, string] {
  if (state === 'failed' && endedBy === 'watchdog') return ['stalled', 'stalled'];
  if (state === 'partial') return ['partial', 'partly done'];
  if (state === 'running' || !state) return ['run', 'running'];
  return [state, state];
}

/** `40 of 64` in a result line: what a partly done job got of what it wanted. */
export function gotOf(text: string | null | undefined): { got: number; want: number } | null {
  const m = /(\d+) of (\d+)/.exec(text ?? '');
  const got = Number(m?.[1]);
  const want = Number(m?.[2]);
  return m && want > 0 && got <= want ? { got, want } : null;
}

/** The queued job id of a timeline job group (`job:12:345`). */
const idOf = (key: string): number => Number(key.split(':')[1]);

export interface AwayView {
  render(s: Lite): void;
  /** The last timeline (tests). */
  timeline(): Timeline | null;
}

const tzNow = (): number => -new Date().getTimezoneOffset();
const LEVEL_KEY = 'bbpanel-level';

export function setupAway(page: Page, views: Views, jobs: JobsView): AwayView {
  const { ui } = page;
  const env = ui.env;
  const el = (id: string): El => ui.need(id);
  const doc = ui.doc;
  const baseTitle = doc.title ?? 'BedrockBot panel';
  let shown = false;
  let tl: Timeline | null = null;
  let away: PanelAway | null = null;
  let lastMark = -1;
  let refreshT: unknown = 0;
  let fetching = false;
  let filter = 'all';
  const askEls = new Map<number, { card: El; left: El }>();

  const seen = (): number | null => {
    const v = Number(ui.store.get(SEEN_KEY) ?? 'NaN');
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const send = (cmd: string): void => void page.send(cmd, true);
  const button = (label: string, aria: string, fn: () => void, cls = 'btn small'): El => {
    const b = ui.el('button', cls, label);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    b.addEventListener('click', fn);
    return b;
  };

  // ---- the detail level: how many lines a job shows (quiet: alerts; normal: notable too; verbose: the facts; debug: every line on a tap)
  const act = el('p-activity');
  const levels = [...doc.querySelectorAll('[data-lvl]')];
  const setLevel = (v: string): void => {
    act.dataset.lvl = v;
    for (const b of levels) b.classList.toggle('on', b.dataset.lvl === v);
  };
  for (const b of levels)
    b.addEventListener('click', () => {
      setLevel(b.dataset.lvl ?? '1');
      ui.store.set(LEVEL_KEY, b.dataset.lvl ?? '1');
    });
  setLevel(/^[0-3]$/.test(ui.store.get(LEVEL_KEY) ?? '') ? ui.store.get(LEVEL_KEY)! : '1');
  const chips = [...doc.querySelectorAll('[data-f]')];
  const setFilter = (f: string): void => {
    filter = f;
    for (const b of chips) b.classList.toggle('on', b.dataset.f === f);
    renderEarlier();
  };
  for (const b of chips) b.addEventListener('click', () => setFilter(b.dataset.f ?? 'all'));

  // ---- the window and its timeline
  const sinceSel = el('aw-since');
  const windowOf = (now: number): { since: number; mode: 'look' | 'hours'; first: boolean } => {
    if (sinceSel.value && sinceSel.value !== 'look') return { since: now - Number(sinceSel.value) * 3_600_000, mode: 'hours', first: false };
    const s = seen();
    return s ? { since: s, mode: 'look', first: false } : { since: now - 8 * 3_600_000, mode: 'look', first: true };
  };
  const load = (): void => {
    if (!shown || fetching) return;
    fetching = true;
    const now = Date.now();
    const w = windowOf(now);
    const url = `${TIMELINE_PATH}?since=${Math.floor(w.since)}&group=job&tz=${tzNow()}`;
    void env
      .fetch(url, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`${TIMELINE_PATH} ${r.status}`);
        tl = (await r.json()) as Timeline;
        ui.text('aw-sum', summaryText(tl, w.mode, w.first, Date.now()));
        renderEarlier();
      })
      .catch((e: unknown) => {
        ui.text('aw-sum', `the timeline did not load (${why(e)})`);
        renderEarlier();
      })
      .finally(() => {
        fetching = false;
      });
  };
  const loadSoon = (): void => {
    if (refreshT) return;
    refreshT = env.setTimeout(() => {
      refreshT = 0;
      load();
    }, AWAY_REFRESH_MS);
  };
  sinceSel.addEventListener('change', load);
  el('aw-seen').addEventListener('click', () => {
    ui.store.set(SEEN_KEY, String(Date.now()));
    sinceSel.value = 'look';
    load();
    paint();
  });

  function lineEl(text: string, sev: string, ts: number): El {
    const d = ui.el('div', `awl sev-${sev}`);
    d.appendChild(ui.el('span', 'muted', `${hourLabel(ts, tzNow())} `));
    d.appendChild(ui.el('span', '', text));
    return d;
  }
  function meter(g: { got: number; want: number }): El {
    const row = ui.el('div', 'got');
    const m = ui.el('span', 'meter');
    const i = ui.el('i');
    i.style.width = `${Math.round((g.got / g.want) * 100)}%`;
    m.appendChild(i);
    row.appendChild(m);
    row.appendChild(ui.el('span', 'num small', `${g.got} of ${g.want}`));
    return row;
  }
  /** A result: an ended queued job (from the jobs summary, or a timeline group with its queue entry). */
  function resultHead(box: El, cls: [string, string], title: string, when: string): void {
    const head = ui.el('div', 'awgh');
    head.appendChild(ui.el('span', `pill ${cls[0]}`, cls[1]));
    head.appendChild(ui.el('b', 'grow', title));
    if (when) head.appendChild(ui.el('time', '', when));
    box.appendChild(head);
  }
  function jobActs(box: El, j: QueueJobView | undefined, cls: string): void {
    if (!j || !['failed', 'partial', 'stalled', 'cancelled'].includes(cls)) return;
    const acts = ui.el('div', 'acts');
    acts.dataset.need = 'member';
    acts.appendChild(button('Retry', `run job ${j.id} again (!queue retry ${j.id})`, () => page.preview({ title: `Retry #${j.id} ${j.command}`, cmd: `!queue retry ${j.id}` })));
    box.appendChild(acts);
  }
  function groupEl(g: TimelineGroup): El {
    const j = g.kind === 'job' ? jobs.ended(idOf(g.key)) : undefined;
    const box = ui.el('div', `awg${g.kind === 'hour' ? ' auto' : ''}`);
    box.dataset.group = g.key;
    const span = `${hourLabel(g.from, tzNow())}${g.to - g.from > 60_000 ? ` to ${hourLabel(g.to, tzNow())}` : ''}`;
    const cls = resultOf(j?.state ?? g.state, j?.endedBy);
    if (g.kind === 'job') resultHead(box, cls, `${g.title}${j?.tries && j.tries > 1 ? ` (${j.tries} tries)` : ''}`, `${span}${j ? `${took(j)} · ${j.by}` : ''}`);
    else resultHead(box, ['off', 'by itself'], span, '');
    const end = j ? endText(j) : g.end;
    if (end) box.appendChild(ui.el('div', 'why', end));
    const got = cls[0] === 'partial' ? gotOf(end) : null;
    if (got) box.appendChild(meter(got));
    for (const l of g.head) box.appendChild(lineEl(l.text, l.sev, l.ts));
    if (g.moreHead) box.appendChild(ui.el('div', 'muted small facts', `${g.moreHead} earlier notable lines (in the folded list)`));
    if (g.facts) box.appendChild(ui.el('div', 'small facts', g.facts));
    if (g.folded.n) {
      const more = ui.el('div', 'awfold');
      more.appendChild(
        button(
          `${g.folded.n} more: ${g.folded.text}`,
          'show every line of this group',
          () => {
            const url = `/api/events?since=${Math.max(0, g.ids[0] - 1)}&until=${g.ids[1]}&limit=200`;
            void env
              .fetch(url, { cache: 'no-store', credentials: 'same-origin' })
              .then(async (r) => {
                if (!r.ok) throw new Error(`events ${r.status}`);
                const got = (await r.json()) as { events: { ts: number; sev: string; text: string }[]; more: boolean };
                ui.clear(more);
                for (const e of got.events) more.appendChild(lineEl(e.text, e.sev === 'info' ? 'debug' : e.sev, e.ts));
                if (got.more) more.appendChild(ui.el('div', 'muted small', 'more lines: the first 200 shown'));
              })
              .catch((e: unknown) => {
                more.appendChild(ui.el('div', 'muted small', `not loaded (${why(e)})`));
              });
          },
          'btn small quiet fold',
        ),
      );
      box.appendChild(more);
    }
    jobActs(box, j, cls[0]);
    return box;
  }
  const bad = (g: TimelineGroup): boolean => {
    const j = g.kind === 'job' ? jobs.ended(idOf(g.key)) : undefined;
    const c = resultOf(j?.state ?? g.state, j?.endedBy)[0];
    return g.kind === 'job' ? ['failed', 'partial', 'stalled'].includes(c) : g.head.some((l) => l.sev === 'alert');
  };
  const keep = (g: TimelineGroup): boolean => filter === 'all' || (filter === 'bad' ? bad(g) : filter === 'job' ? g.kind === 'job' : g.kind === 'hour');
  function renderEarlier(): void {
    const list = el('aw-tl');
    const now = el('aw-now');
    ui.clear(list);
    ui.clear(now);
    if (!tl) {
      // no timeline (not loaded): the queue's last results
      const ended = [...(jobs.summary()?.queue?.ended ?? [])].reverse();
      for (const j of ended) {
        const cls = resultOf(j.state, j.endedBy);
        if (filter === 'auto' || (filter === 'bad' && !['failed', 'partial', 'stalled'].includes(cls[0]))) continue;
        const box = ui.el('div', 'awg');
        box.dataset.job = String(j.id);
        resultHead(box, cls, `${jobTitle(j)}${j.tries && j.tries > 1 ? ` (${j.tries} tries)` : ''}`, `${ago(j.endedAt)}${took(j)} · ${j.by}`);
        box.appendChild(ui.el('div', 'why', endText(j)));
        const got = cls[0] === 'partial' ? gotOf(endText(j)) : null;
        if (got) box.appendChild(meter(got));
        jobActs(box, j, cls[0]);
        list.appendChild(box);
      }
      if (!list.firstChild) list.appendChild(ui.el('div', 'muted small', 'no job has ended yet'));
      return;
    }
    for (const g of tl.groups) {
      if (g.kind === 'job' && g.state === 'running') {
        for (const l of g.head) now.appendChild(lineEl(l.text, l.sev, l.ts));
        continue;
      }
      if (keep(g)) list.appendChild(groupEl(g));
    }
    if (tl.olderGroups) list.appendChild(ui.el('div', 'muted small', `${tl.olderGroups} older groups: a shorter window shows them`));
    if (!list.firstChild) list.appendChild(ui.el('div', 'muted small', filter === 'all' ? 'nothing happened in this window' : 'nothing of this kind in this window'));
  }
  jobs.onChange(() => {
    if (shown) renderEarlier();
  });

  // ---- the questions (the first is in the alert slot too)
  function renderAsks(asks: readonly AskView[], now: number): void {
    const box = el('aw-asks');
    const grp = el('g-ask');
    if (grp.hidden !== !asks.length) grp.hidden = !asks.length;
    const ids = new Set(asks.map((a) => a.id));
    for (const id of [...askEls.keys()]) if (!ids.has(id)) askEls.delete(id);
    const order = asks.map((a) => a.id).join(',');
    if (box.dataset.order !== order) {
      box.dataset.order = order;
      ui.clear(box);
      for (const v of asks) {
        const card = ui.el('div', 'awask');
        card.dataset.ask = String(v.id);
        card.appendChild(ui.el('b', '', `#${v.id} ${v.text}`));
        const acts = ui.el('div', 'acts');
        acts.dataset.need = 'member';
        for (const c of v.choices) acts.appendChild(button(`${c.n} ${c.label}`, `answer ${c.id} (${answerLine(v, c.id)})`, () => send(answerLine(v, c.id)), c.id === v.default ? 'btn small primary' : 'btn small'));
        card.appendChild(acts);
        const left = ui.el('div', 'small muted');
        card.appendChild(left);
        box.appendChild(card);
        askEls.set(v.id, { card, left });
      }
    }
    for (const v of asks) {
      const e = askEls.get(v.id);
      const t = askLeft(v, now);
      if (e && e.left.textContent !== t) e.left.textContent = t;
    }
  }

  function renderNotes(notes: readonly Note[]): void {
    const box = el('aw-notes');
    const sig = notes.map((n) => n.ts).join(',');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    ui.clear(box);
    for (const n of [...notes].reverse()) {
      const d = ui.el('div', 'awl sev-alert');
      d.appendChild(ui.el('b', '', `${hourLabel(n.ts, tzNow())} ${n.title}`));
      d.appendChild(ui.el('div', 'small', n.body));
      box.appendChild(d);
    }
    if (!notes.length) box.appendChild(ui.el('div', 'muted small', 'no notification yet'));
  }
  // ---- the count on the Activity tab and the tab's title (the alert slot is shell.ts)
  function paint(): void {
    const a = away;
    const s = seen() ?? 0;
    const count = (a?.asks.length ?? 0) + (a?.notes ?? []).filter((n) => n.ts > s).length;
    const title = count ? `(${count}) ${baseTitle}` : baseTitle;
    if (doc.title !== undefined && doc.title !== title) doc.title = title;
    for (const id of ['dt-n', 'tb-n']) {
      const e = ui.$(id);
      if (!e) continue;
      if (e.hidden !== !(count && !shown)) e.hidden = !(count && !shown);
      ui.text(id, String(count));
    }
  }

  views.on(() => {
    const was = shown;
    shown = views.shows('activity');
    if (was && !shown) ui.store.set(SEEN_KEY, String(Date.now())); // leaving Activity: the next look starts here
    if (shown && !was) {
      if (away) {
        renderAsks(away.asks, Date.now());
        renderNotes(away.notes);
      }
      renderEarlier();
      load();
    }
    paint();
  });

  return {
    render(s: Lite): void {
      const a = s.away ?? null;
      away = a;
      if (!a) return;
      if (shown) {
        renderAsks(a.asks, Date.now());
        renderNotes(a.notes);
        if (a.mark !== lastMark && lastMark !== -1) loadSoon();
      }
      lastMark = a.mark;
      paint();
    },
    timeline: () => tl,
  };
}
