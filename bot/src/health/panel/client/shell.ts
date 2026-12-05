// Decision 0156: the Now strip and the alert slot, on every tab. The strip answers "is it all right and what is it
// doing": the link, the job in plain words with its count, bar and time left, why (the step, the queued job and who
// added it), health, food, armour and free slots, Pause / Resume and Stop. The alert slot shows one thing at a time,
// most urgent first, each with its own buttons: the bot in danger (starving or at critical health, tasks/danger.ts),
// the brake (decision 0152), a question, a job the watchdog stopped
// (stalled), a long job that ended short or a job that gets nowhere (tasks/job-alerts.ts: its note, until a newer note
// says it got on again). Who is signed in: the server writes the device's role into the page (`data-role` on the root) and GET
// /api/me says it again with the name (decision 0155); the page hides what the role may not do (CSS on `data-role`,
// the preview's checks).
import { ME_PATH, SEEN_KEY, type QueueView } from '../shared.ts';
import { askLeft, answerLine } from './away.ts';
import { dur, nice, num, why, type El } from './dom.ts';
import type { Lite, Page } from './page.ts';
import { roleOf, type Role } from './preview.ts';
import type { Views } from './views.ts';

/** GET /api/me (decision 0155): the role, the player or device name, and the device (null for the config token). */
export interface Me {
  role?: string;
  name?: string;
  device?: { name?: string; expiresAt?: number } | null;
}

/** Access's first line: who this browser is signed in as. */
export function meLine(me: Me, now = Date.now()): string {
  const r = roleOf(me.role);
  const as = `${me.name ?? 'someone'}, ${r === 'owner' ? 'an owner' : `a ${r}`}`;
  if (!me.device) return `This browser uses the config token (${as}).`;
  const days = typeof me.device.expiresAt === 'number' ? Math.max(0, Math.ceil((me.device.expiresAt - now) / 86_400_000)) : null;
  return `This browser is signed in as ${as}: device ${me.device.name ?? '-'}${days !== null ? `, ${days} more day${days === 1 ? '' : 's'}` : ''}.`;
}

/** `13 / 32` in a job's line: [done, of]. */
export function countOf(line: string | null | undefined): [number, number] | null {
  const m = /(\d[\d ]*)\s*\/\s*(\d[\d ]*)/.exec(line ?? '');
  if (!m) return null;
  const a = Number(m[1]!.replace(/ /g, ''));
  const b = Number(m[2]!.replace(/ /g, ''));
  return b > 0 && a <= b ? [a, b] : null;
}

/** `14:20` of a time of day (0..23999, 0 = 06:00). */
export function clockOf(tod: number | null | undefined): string | null {
  if (tod == null) return null;
  const h = (tod / 1000 + 6) % 24;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`;
}

/** The strip's pill: [class, words] by what matters most (the brake, the link, a pause, the work). */
export function pillOf(s: Lite, q: QueueView | null): [string, string] {
  if (s.brake) return ['stop', 'brake on'];
  if (s.link.phase !== 'online') return ['stop', s.link.phase === 'signin' ? 'signing in' : s.link.phase];
  if (s.paused) return ['wait', 'paused'];
  if (s.job) return s.job.state === 'active' ? ['run', 'working'] : ['wait', s.job.state === 'held' ? 'waiting' : s.job.state];
  if (q?.running) return ['run', 'working'];
  if (q?.waiting.length) return ['wait', q.paused ? 'queue paused' : 'waiting'];
  return ['', 'idle'];
}

export interface Alert {
  kind: 'brake' | 'danger' | 'ask' | 'stalled' | 'job';
  crit: boolean;
  label: string;
  text: string;
  sub: string;
  acts: { label: string; cls?: string; need?: string; run: () => void }[];
}

export interface Shell {
  render(s: Lite): void;
  role(): Role;
}

const DISMISS_KEY = 'bbpanel-alert';

export function setupShell(page: Page, views: Views, queue: () => QueueView | null): Shell {
  const { ui } = page;
  const env = ui.env;
  const root = ui.doc.documentElement;
  let role: Role = root.dataset.role ? roleOf(root.dataset.role) : 'owner';

  // ---- who is signed in (the page's role until /api/me answers)
  const setRole = (r: Role, name: string | null): void => {
    role = r;
    root.dataset.role = r;
    const chip = ui.need('rolechip');
    chip.hidden = !name;
    ui.text('rolechip', name ? `${name} · ${r}` : '');
  };
  void env
    .fetch(ME_PATH, { cache: 'no-store', credentials: 'same-origin' })
    .then(async (r) => {
      if (!r.ok) return; // a 401 has sent the page to the sign-in already (main.ts signInOn401)
      const me = (await r.json()) as Me;
      setRole(roleOf(me.role), typeof me.name === 'string' ? me.name : null);
      ui.text('ac-me', meLine(me));
    })
    .catch((e: unknown) => env.console.debug(`panel: me: ${why(e)}`));
  setRole(role, null);

  // ---- the strip's buttons
  ui.need('btn-stop').addEventListener('click', () => void page.send('!stop', true));
  ui.need('btn-pause').addEventListener('click', () => void page.send('!pause', true));
  ui.need('btn-resume').addEventListener('click', () => void page.send('!resume', true));

  function strip(s: Lite): void {
    const q = queue();
    const v = s.self;
    const where = [v.dimension, v.day != null ? `day ${v.day}` : null, clockOf(v.timeOfDay), v.pos ? `${Math.round(v.pos.x)} ${Math.round(v.pos.y)} ${Math.round(v.pos.z)}` : null].filter(Boolean).join(' · ');
    ui.text('now-where', where || s.bot.state);
    const pill = pillOf(s, q);
    const pe = ui.need('now-pill');
    const pc = `pill ${pill[0]}`;
    if (pe.className !== pc) pe.className = pc;
    ui.text('now-pill', pill[1]);
    const j = s.job;
    const r = q?.running ?? null;
    const c = countOf(j?.line);
    ui.text('now-what', j ? nice(j.name) : r ? r.command : s.brake ? 'stopped by the brake' : 'nothing to do');
    ui.text('now-count', c ? `${c[0]} / ${c[1]}` : '');
    ui.text('now-eta', j?.etaS != null ? `about ${dur(j.etaS)} left` : '');
    const m = ui.need('now-meter');
    if (m.hidden !== !c) m.hidden = !c;
    if (c) ui.width('now-bar', (c[0] / c[1]) * 100);
    const from = r ? `queued job #${r.id}, added by ${r.by}${r.tries && r.tries > 1 ? `, try ${r.try ?? r.tries} of ${r.tries}` : ''}` : j ? 'typed' : '';
    const waits = q?.waiting.length ? `${q.waiting.length} waiting${q.paused ? ' (the queue is paused)' : ''}` : '';
    ui.text('now-why', [j?.line ?? r?.line ?? '', from, waits].filter(Boolean).join(' · '));
    // the vitals: health, food, armour, free slots
    const vital = (id: string, n: number | null, of: number, low: boolean, txt?: string): void => {
      ui.text(`v-${id}`, n == null ? '-' : (txt ?? num(Math.round(n * 10) / 10)));
      ui.width(`b-${id}`, n == null ? 0 : (n / of) * 100);
      const box = ui.$(`v-${id}`)?.closest?.('.vital');
      if (box && box.classList.contains('low') !== low) box.classList.toggle('low', low);
    };
    // the server's words (chat/vitals.ts, as !health says them): red when critical, hungry or starving
    vital('health', v.health, 20, v.healthWord === 'critical' || v.healthWord === 'dead');
    vital('food', v.food, 20, v.foodWord === 'hungry' || v.foodWord === 'starving');
    const inv = s.inventory;
    vital('armour', inv ? inv.armourPoints : null, 20, false);
    const free = inv ? inv.free : null;
    vital('slots', free, 36, free != null && free <= 2, free == null ? undefined : `${free} free`);
    const pb = ui.need('btn-pause');
    const rb = ui.need('btn-resume');
    if (pb.hidden !== (s.paused === true)) pb.hidden = s.paused === true;
    if (rb.hidden !== (s.paused !== true)) rb.hidden = s.paused !== true;
    pb.disabled = s.paused == null;
    ui.text('pg-mode', page.streaming() ? 'live stream' : 'polling every 2 s');
  }

  // ---- the alert slot
  // Its `See what happened`: Activity's Earlier list, filtered to what needs a look, scrolled to (on a phone the Now tab
  // already shows Activity under the alert, so only showing that tab would change nothing on the screen).
  const lookAtActivity = (): void => {
    views.show('activity');
    ui.$('af-bad')?.click?.();
    ui.$('g-earlier')?.scrollIntoView?.({ block: 'start' });
  };
  // a note's pointer to the panel (health/panel/notes.ts, for Discord and the game) says nothing inside the panel
  const inPanel = (t: string): string => t.replace(/\s*The panel's Activity (shows what led to it|has the rest)\.$/, '');
  const dismissed = (): number => Number(ui.store.get(DISMISS_KEY) ?? '0') || 0;
  function alertOf(s: Lite): Alert | null {
    const dg = s.danger; // tasks/danger.ts: first, the bot may die
    if (dg) {
      return {
        kind: 'danger',
        crit: true,
        label: dg.why === 'health' ? 'Health low' : 'Starving',
        text: `${dg.text.charAt(0).toUpperCase()}${dg.text.slice(1)}.`,
        sub: `Since ${new Date(dg.since).toLocaleTimeString()}. The bot says it in the game too, again every 30 min while it lasts.`,
        acts: [
          { label: 'Send it home', cls: 'btn primary', need: 'member', run: () => page.preview({ title: 'Send the bot home', cmd: '!home go' }) },
          { label: 'See what happened', run: lookAtActivity },
        ],
      };
    }
    const b = s.brake;
    if (b) {
      return {
        kind: 'brake',
        crit: true,
        label: 'Brake on',
        text: `The bot stopped working: ${b.why || 'repeated trouble'}.`,
        sub: `${b.since ? `Since ${new Date(b.since).toLocaleTimeString()}. ` : ''}The queue waits, the jobs stopped, the chores hold. Queued jobs still go in.`,
        acts: [
          { label: 'See what happened', run: lookAtActivity },
          { label: 'Release the brake', cls: 'btn primary', need: 'owner', run: () => void page.send('!brake release', true) },
        ],
      };
    }
    const a = s.away?.asks[0];
    if (a) {
      return {
        kind: 'ask',
        crit: false,
        label: 'Question',
        text: `#${a.id} ${a.text}`,
        sub: askLeft(a, Date.now()),
        acts: a.choices.map((c) => ({ label: c.label, cls: c.id === a.default ? 'btn primary' : 'btn', need: 'member', run: () => void page.send(answerLine(a, c.id), true) })),
      };
    }
    const seen = Math.max(dismissed(), Number(ui.store.get(SEEN_KEY) ?? '0') || 0);
    const j = [...(queue()?.ended ?? [])].reverse().find((x) => x.endedBy === 'watchdog' && (x.endedAt ?? 0) > seen);
    const n = [...(s.away?.notes ?? [])].reverse().find((x) => x.title.endsWith(' stalled') && x.ts > seen);
    // tasks/job-alerts.ts: the newest of a long job's end, a job that gets nowhere and its end (job.working: nothing shown)
    const jn = [...(s.away?.notes ?? [])].reverse().find((x) => x.kind === 'job.long' || x.kind === 'job.nowork' || x.kind === 'job.working');
    if (jn && jn.kind !== 'job.working' && jn.ts > seen && (!j || (j.endedAt ?? 0) < jn.ts) && (!n || n.ts < jn.ts)) {
      const leaveJ = { label: 'Leave it', cls: 'btn quiet', run: () => ui.store.set(DISMISS_KEY, String(jn.ts)) };
      return {
        kind: 'job',
        crit: false,
        label: jn.kind === 'job.long' ? 'Job ended short' : 'No progress',
        text: `${jn.title.charAt(0).toUpperCase()}${jn.title.slice(1)}.`,
        sub: jn.body,
        acts: [{ label: 'See what happened', run: lookAtActivity }, leaveJ],
      };
    }
    if (!j && !n) return null;
    const ts = Math.max(j?.endedAt ?? 0, n?.ts ?? 0);
    const leave = { label: 'Leave it', cls: 'btn quiet', run: () => ui.store.set(DISMISS_KEY, String(ts)) };
    const look = { label: 'See what happened', run: lookAtActivity };
    return {
      kind: 'stalled',
      crit: false,
      label: 'Stalled',
      text: j ? `#${j.id} ${j.command} made no progress, so the watchdog stopped it.` : `${n!.title}.`,
      sub: j ? (j.why ?? j.end ?? '') : (n?.body ?? ''),
      acts: j ? [{ label: 'Retry', cls: 'btn primary', need: 'member', run: () => page.preview({ title: `Retry #${j.id} ${j.command}`, cmd: `!queue retry ${j.id}` }) }, look, leave] : [look, leave],
    };
  }
  let alertSig = '';
  function alert(s: Lite): void {
    const a = alertOf(s);
    const box = ui.need('alert');
    if (box.hidden !== !a) box.hidden = !a;
    if (!a) {
      alertSig = '';
      return;
    }
    const cls = `alert${a.crit ? ' crit' : ''}`;
    if (box.className !== cls) box.className = cls;
    ui.text('al-lab', a.label);
    ui.text('al-text', a.text);
    ui.text('al-sub', inPanel(a.sub));
    const sig = `${a.kind}|${a.text}|${a.acts.map((x) => x.label).join(',')}`;
    if (sig === alertSig) return;
    alertSig = sig;
    const acts = ui.need('al-acts');
    ui.clear(acts);
    for (const x of a.acts) {
      const b: El = ui.el('button', x.cls ?? 'btn', x.label);
      b.type = 'button';
      if (x.need) b.dataset.need = x.need;
      b.addEventListener('click', () => {
        x.run();
        render(page.last);
      });
      acts.appendChild(b);
    }
  }

  function render(s: Lite): void {
    strip(s);
    alert(s);
  }
  return { render, role: () => role };
}
