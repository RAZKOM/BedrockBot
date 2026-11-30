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
export type Role = 'owner' | 'member' | 'viewer';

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
  return w === 'wp' && (a.length === 0 || a[0] === 'list');
}

/** The role from GET /api/me (`owner` and `admin`: every command; `member`; anything else watches). */
export const roleOf = (r: unknown): Role => {
  const s = typeof r === 'string' ? r.toLowerCase() : '';
  return s === 'owner' || s === 'admin' ? 'owner' : s === 'member' ? 'member' : 'viewer';
};

/** Decision 0156 with the owner's answer: a member may do everything except change the settings, the roles and the brake (and `!run`, `!test`). The server checks too. */
export function allowed(role: Role, cmd: string): boolean {
  if (role === 'owner') return true;
  if (role === 'viewer') return readOnly(cmd);
  const [w = '', ...a] = words(cmd);
  if (w === 'queue' && a[0] === 'add') return allowed(role, a.slice(1).join(' '));
  if (['set', 'mode', 'verbose', 'role', 'roles', 'run', 'test'].includes(w)) return false;
  if (w === 'brake') return a.length === 0 || a[0] === 'status';
  return !(w === 'panel' && a.length > 0 && a[0] !== 'login');
}

/** The line about the running work (the owner's answer: after a Run now the queue goes on by itself). */
export function runningLine(q: QueueView | null, job: { name: string; line: string } | null, cmd: string): string | null {
  if (readOnly(cmd)) return null;
  const last = q?.waiting.at(-1) ?? q?.running;
  const behind = last ? ` Add to queue puts it behind #${last.id}.` : '';
  if (q?.running) return `Run now goes first: #${q.running.id} ${q.running.command} waits and goes on after it.${behind}`;
  if (job) return `Run now replaces ${job.name} (${job.line}).${behind}`;
  return behind ? behind.trim() : null;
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

  const resolved = (): string | null => {
    if (!req) return null;
    if (!req.name) return req.cmd;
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
    const role = ctx.role();
    const may = allowed(role, r.cmd);
    if (!may) checks.push(['no', role === 'member' ? 'A member may not change the settings, the roles or the brake: the owner can.' : 'You are signed in to watch: ask the owner for the member role to send commands.']);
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
    run.className = r.danger ? 'btn danger' : 'btn primary';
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
