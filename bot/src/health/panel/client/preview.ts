// Decision 0156: the one preview every action goes through (the command bar, the chips, the map's actions, an
// inventory cell, an Items row, a Retry, a mode change). It shows a plain title, the exact command and the checks
// (what the caller knows, such as a size or a limit; the signed-in role; the link; the brake; what happens to the
// running job), then Run now (red when it destroys something) or Add to queue, or Cancel. Nothing is sent before a
// tap. A command that only answers (`!status`, a bare `!queue`) runs at once without it.
import type { QueueView } from '../shared.ts';
import type { El } from './dom.ts';
import { offlineOk, wpName } from './menu.ts';
import type { Page } from './page.ts';

export type CheckKind = 'ok' | 'info' | 'warn' | 'no';
export type Role = 'owner' | 'member' | 'guest';

export interface PreviewReq {
  title: string;
  /** The chat command; `{name}` in it is asked first (`name` is the prompt). */
  cmd: string;
  name?: string;
  /** It destroys something (a drop, a dig, a quarry): Run now is red. */
  danger?: boolean;
  checks?: [CheckKind, string][];
}

/** The queue never holds these (tasks/queue.ts QUEUE_REFUSE; a guard test keeps the two lists the same). */
export const NOT_QUEUED = ['queue', 'goals', 'stop', 'pause', 'resume', 'quit', 'follow', 'learn', 'test', 'do', 'yes', 'no', 'answer', 'brake'];

const words = (cmd: string): string[] => cmd.trim().replace(/^!/, '').toLowerCase().split(/\s+/).filter(Boolean);

/** A command that only answers: it runs at once, without a preview. */
export function readOnly(cmd: string): boolean {
  const [w = '', ...a] = words(cmd);
  if (['status', 'pos', 'inv', 'health', 'help', 'commands', 'stock', 'boxes', 'colors'].includes(w)) return true;
  if (['queue', 'goals', 'brake', 'notify', 'discord'].includes(w)) return a.length === 0 || a[0] === 'status';
  if (w === 'trades') return a[0] !== 'near';
  return w === 'wp' && (a.length === 0 || a[0] === 'list');
}

/** The role from GET /api/me (decision 0155: `owner`, `member`; anything else is a guest, who may only read). */
export const roleOf = (r: unknown): Role => {
  const s = typeof r === 'string' ? r.toLowerCase() : '';
  return s === 'owner' ? 'owner' : s === 'member' ? 'member' : 'guest';
};

/** What a guest may run (chat/roles.ts COMMAND_ROLES `guest`, a bare `!queue` and `!trades` but `near` besides). */
const GUEST = ['help', 'commands', 'status', 'pos', 'health', 'inv', 'role'];

/** What only the owner may run (chat/roles.ts COMMAND_ROLES; a guard test keeps the two the same). */
function ownersOnly(w: string, a: readonly string[]): boolean {
  const f = a[0] ?? '';
  switch (w) {
    case 'run':
    case 'test':
    case 'quit':
    case 'fill':
    case 'empty':
    case 'clone':
    case 'structure':
    case 'undo':
    case 'scan':
      return true;
    case 'set': // roles.ts OWNER_SETTINGS
      return a.length >= 2 || /^(discordusers|discordchannels|discordnotes|members)$/i.test(f);
    case 'verbose':
      return a.length >= 2;
    case 'mode':
    case 'brake':
      return a.length > 0 && f !== 'status';
    case 'sleep':
      return f === 'on' || f === 'off';
    case 'guard':
      return /^\d/.test(f);
    case 'breed':
      return f === 'pen';
    case 'discord':
      return ['add', 'remove', 'people', 'sync'].includes(f) || (f === 'commands' && (a[1] === 'sync' || a[1] === 'remove'));
    case 'panel':
      return f === 'devices' || f === 'revoke';
    case 'mending':
      return f === 'slot';
    case 'build': // Track BD2: a design built elsewhere saves a copy (chat/roles.ts isDesignAt)
      return f.toLowerCase() === 'design' && (a[2] ?? '').toLowerCase() === 'at';
    case 'design': // decision 0170 (Track DG7: `status`, read only)
      return !((a.length === 1 && ['list', 'cost', 'presets', 'status'].includes(f.toLowerCase())) || (a.length === 2 && ['versions', 'bill'].includes(f.toLowerCase())));
    default:
      return false;
  }
}

/**
 * Decision 0155, as the command dispatch checks it (chat/roles.ts): a member may do everything except change the
 * settings, the roles and the brake, `!run`, `!test` and `!quit`; a guest only the read-only commands. The server checks
 * again.
 */
export function allowed(role: Role, cmd: string): boolean {
  if (role === 'owner') return true;
  const [w = '', ...a] = words(cmd);
  if (w === 'queue') {
    if (a.length === 0 || a[0] === 'list' || a[0] === 'status') return true;
    return role === 'member' && (a[0] !== 'add' || allowed(role, a.slice(1).join(' ')));
  }
  if (role === 'guest') return GUEST.includes(w) || (w === 'trades' && a[0] !== 'near');
  return !ownersOnly(w, a);
}

/** The preview's line when the role does not reach the command. */
export function refusedLine(role: Role): string {
  return role === 'member'
    ? 'A member may not change the settings, the roles or the brake, nor use !run, !test, !quit, !design (but its list, cost, presets and versions) or the world commands (!fill, !empty, !clone, !structure, !undo): the owner can.'
    : 'Only the bot\'s owners and members may send commands: ask the owner to add you to the members.';
}

/**
 * The line about the running work (decision 0155: a command run now holds the queue while it works, and the queue goes
 * on by itself when it has ended; a bare `!stop` pauses it).
 */
export function runningLine(q: QueueView | null, job: { name: string; line: string } | null, cmd: string): string | null {
  if (readOnly(cmd)) return null;
  const [w = '', ...a] = words(cmd);
  const last = q?.waiting.at(-1) ?? q?.running;
  const behind = last ? ` Add to queue puts it behind #${last.id}.` : '';
  const queued = !!q && (!!q.running || q.waiting.length > 0);
  if (w === 'stop' && a.length === 0) {
    const what = q?.running ? `#${q.running.id} ${q.running.command}` : job ? job.name : null;
    if (!what && !queued) return null;
    return `${what ? `!stop ends ${what}` : '!stop ends what runs'}${queued ? ' and pauses the queue: !queue resume goes on' : ''}.`;
  }
  const after = !queued ? '' : q.paused ? ' The queue stays paused.' : ' The queue waits while it runs and goes on by itself when it has ended.';
  if (q?.running) {
    const same = words(q.running.command)[0] === w;
    return `Run now goes first: #${q.running.id} ${q.running.command} ${same ? 'ends (this one replaces it)' : 'waits and goes on after it'}.${after}${behind}`;
  }
  if (job) return `Run now replaces ${job.name} (${job.line}).${after}${behind}`;
  return queued ? `${after.trim()}${behind}` : null;
}

/** Decision 0157: an operator command the bot previews itself (it reads the world); Run now sends it with `yes`. */
export function asksBot(cmd: string): boolean {
  const [w = '', ...a] = words(cmd);
  if (['yes', 'no', 'list'].includes(a.at(-1) ?? '')) return false;
  return ['fill', 'empty', 'clone', 'undo'].includes(w) || (w === 'structure' && a[0] === 'load');
}

export interface Preview {
  open(r: PreviewReq): void;
  close(): void;
  isOpen(): boolean;
  /** The state moved (the link, the brake, the running job): the checks again. */
  refresh(): void;
}

export function setupPreview(page: Page, ctx: { role(): Role; queue(): QueueView | null }): Preview {
  const { ui } = page;
  const el = (id: string): El => ui.need(id);
  const card = el('pv');
  const nameIn = el('pv-name');
  const run = el('pv-run');
  const queue = el('pv-queue');
  let req: PreviewReq | null = null;
  /** The bot's own preview of an operator command (null while asked). */
  let bot: { ok: boolean; lines: string[] } | null = null;

  const resolved = (): string | null => {
    if (!req) return null;
    if (!req.name) return asksBot(req.cmd) ? `${req.cmd} yes` : req.cmd;
    const n = wpName(nameIn.value);
    return n ? req.cmd.replace('{name}', n) : null;
  };
  function render(): void {
    if (!req) return;
    const r = req;
    const c = resolved();
    ui.text('pv-title', r.title);
    ui.text('pv-cmd', c ?? r.cmd.replace('{name}', '<name>'));
    const checks: [CheckKind, string][] = [...(r.checks ?? [])];
    const op = asksBot(r.cmd);
    if (op) for (const l of bot?.lines ?? ['Asking the bot what it would change...']) checks.push([!bot ? 'info' : !bot.ok ? 'no' : l.includes(' careful: ') ? 'warn' : 'info', l]);
    const role = ctx.role();
    const may = allowed(role, r.cmd) && (!op || !!bot?.ok);
    if (!may) checks.push(['no', refusedLine(role)]);
    const linkOk = page.link.commands || offlineOk(r.cmd);
    if (!linkOk) checks.push(['no', `${page.link.title || 'The bot is not in the game'}: Run now is off until the bot is back; Add to queue still works.`]);
    const brake = page.last.brake;
    if (brake) checks.push(['warn', `The brake is on (${brake.why || 'repeated trouble'}): Run now is off; Add to queue still works, and the queue goes on once the brake is released.`]);
    const w = words(r.cmd)[0] ?? '';
    const canQueue = !NOT_QUEUED.includes(w);
    const line = runningLine(ctx.queue(), page.last.job, r.cmd);
    if (line) checks.push(['info', canQueue ? line : line.replace(/ Add to queue.*$/, '')]);
    if (r.name && !c) checks.push(['warn', `${r.name}: 1 to 32 of a-z 0-9 _ -`]);
    const list = el('pv-checks');
    ui.clear(list);
    for (const [k, t] of checks) list.appendChild(ui.el('li', k, t));
    run.className = r.danger || op ? 'btn danger' : 'btn primary';
    run.disabled = !may || !linkOk || !!brake || c === null;
    queue.hidden = !canQueue;
    queue.disabled = !may || c === null;
  }
  const close = (): void => {
    req = null;
    if (!card.hidden) card.hidden = true;
  };
  const go = (asJob: boolean): void => {
    const c = resolved();
    if (!c) return;
    close();
    if (ui.doc.documentElement.dataset.cmd) delete ui.doc.documentElement.dataset.cmd;
    void page.send(asJob ? `!queue add ${c}` : c, true);
  };
  run.addEventListener('click', () => go(false));
  queue.addEventListener('click', () => go(true));
  el('pv-cancel').addEventListener('click', close);
  el('pv-close').addEventListener('click', close);
  nameIn.addEventListener('input', render);
  nameIn.addEventListener('keydown', (ev) => {
    if (ev?.key === 'Enter' && !run.disabled) go(false);
  });

  return {
    open(r) {
      if (readOnly(r.cmd) && !r.checks?.length && !r.danger) {
        void page.send(r.cmd, true);
        return;
      }
      req = r;
      bot = null;
      if (asksBot(r.cmd))
        void ui.env
          .fetch(`/api/preview?cmd=${encodeURIComponent(r.cmd)}`, { cache: 'no-store', credentials: 'same-origin' })
          .then((res) => res.json())
          .then((j) => j as { ok: boolean; lines: string[] }, () => ({ ok: false, lines: ['The bot did not answer: try again.'] }))
          .then((j) => {
            if (req !== r) return;
            bot = { ok: !!j.ok, lines: Array.isArray(j.lines) ? j.lines : [] };
            render();
          });
      nameIn.hidden = !r.name;
      if (r.name) {
        nameIn.value = '';
        nameIn.setAttribute('placeholder', r.name);
      }
      card.hidden = false;
      render();
      (r.name ? nameIn : run).focus?.();
    },
    close,
    isOpen: () => !card.hidden,
    refresh: () => {
      if (req) render();
    },
  };
}
