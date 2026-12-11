// The command bar (docs/panel.md "The command bar", decision 0156): send() posts one chat command to /api/cmd
// (refused locally when the bot is not in the game and the command needs it), the bar with its suggestions as you
// type (the commands from GET /api/help, then the waypoints after goto and fly, then the items carried and stored
// after get, bring, stock and craft), the six fixed chips, and the last replies above it. Enter or Preview opens the
// preview; text that is no command goes to the planner (`!do`), whose plan shows before anything runs.
import { why, type El } from './dom.ts';
import { offlineOk, paletteMatch, type PaletteCommand } from './menu.ts';
import type { Page } from './page.ts';

interface CmdReply {
  command?: string;
  ok?: boolean;
  replies?: string[];
  error?: string;
}

export interface Commands {
  /** The palette's commands once loaded (the Help tab fills it too). */
  setHelp(cmds: PaletteCommand[]): void;
  hidePalette(): void;
}

/** What the bar's text asks for: the command as typed, or plain words for the planner. */
export function barCommand(text: string, known: readonly string[] | null): { cmd: string; plain: boolean } | null {
  const v = text.trim();
  if (!v) return null;
  const w = v.replace(/^!/, '').split(/\s+/)[0]!.toLowerCase();
  if (v.startsWith('!') || !known || known.includes(w)) return { cmd: `!${v.replace(/^!/, '')}`, plain: false };
  return { cmd: `!do ${v}`, plain: true };
}

/** The suggestions after a command's first word: [what is filled in, what is said of it]. */
export function argSuggestions(text: string, places: readonly string[], items: readonly [string, string][]): [string, string][] {
  const v = text.replace(/^!/, '');
  const sp = v.indexOf(' ');
  if (sp < 0) return [];
  const w = v.slice(0, sp).toLowerCase();
  const rest = v.slice(sp + 1).toLowerCase();
  if (rest.includes(' ')) return [];
  if (w === 'goto' || w === 'fly') return places.filter((p) => p.toLowerCase().startsWith(rest)).slice(0, 8).map((p) => [`!${w} ${p}`, 'waypoint']);
  if (['get', 'bring', 'stock', 'craft'].includes(w)) {
    const r = rest.replace(/ /g, '_');
    return items.filter(([n]) => n.startsWith(r) || (r.length > 1 && n.includes(r))).slice(0, 8).map(([n, said]) => [`!${w} ${n} `, said]);
  }
  return [];
}

export function setupCommands(page: Page, places: () => string[], items: () => [string, string][]): Commands {
  const { ui } = page;
  const env = ui.env;
  const replies = ui.need('replies');

  /** POST one command; `sent`: it went to the panel (the state is asked again after it). */
  const post = async (cmd: string): Promise<{ ok: boolean; text: string; sent?: boolean }> => {
    if (!cmd) return { ok: false, text: '' };
    if (!page.link.commands && !offlineOk(cmd)) {
      const text = `not sent: ${page.link.title || 'the bot is not in the game'}. ${page.link.kind === 'down' ? 'The panel does not answer.' : '!status, !set, !help, !stop and !queue still work.'}`;
      replies.textContent = `> ${cmd}\n${text}`;
      return { ok: false, text };
    }
    replies.textContent = `> ${cmd}\n...`;
    let out: { ok: boolean; text: string };
    try {
      const res = await env.fetch('/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ text: cmd }) });
      const r = (await res.json().catch(() => ({ error: `the panel answered ${res.status}` }))) as CmdReply;
      const ok = res.ok && r.ok !== false;
      out = { ok, text: r.replies?.length ? r.replies.join('\n') : (r.error ?? (ok ? '(no reply yet; see the bot chat in Activity)' : 'failed')) };
      replies.textContent = `> ${(r.command ?? '') || cmd}\n${out.text}`;
    } catch (e) {
      out = { ok: false, text: `error: ${why(e)}` };
      replies.textContent = `> ${cmd}\n${out.text}`;
    }
    return { ...out, sent: true };
  };
  page.run = async (raw) => {
    const { ok, text, sent } = await post(raw.trim());
    if (sent) page.refreshSoon();
    return { ok, text };
  };
  page.send = async (raw, pop) => {
    const cmd = raw.trim();
    if (!cmd) return '';
    const { text, sent } = await post(cmd);
    if (pop) page.toast(`${cmd}\n${text}`);
    if (sent) page.refreshSoon();
    return text;
  };

  // ---- the chips: fixed commands, each through the preview
  for (const b of ui.doc.querySelectorAll('button.q')) {
    const c = b.dataset.cmd ?? '';
    b.addEventListener('click', () => page.preview({ title: (b.textContent ?? '').trim() || c, cmd: c }));
  }

  // ---- the suggestions: the registered commands (GET /api/help once), then a command's arguments
  let help: PaletteCommand[] | null = null;
  let waiting = false;
  let on = false;
  const input = ui.need('cmd');
  const pal = ui.need('palette');
  const load = async (): Promise<void> => {
    if (help || waiting) return;
    waiting = true;
    try {
      const res = await env.fetch('/api/help', { cache: 'no-store', credentials: 'same-origin' });
      if (res.ok) help = ((await res.json()) as { commands: PaletteCommand[] }).commands;
    } catch {
      /* no suggestions; the bar still works */
    }
    waiting = false;
    draw();
  };
  const hide = (): void => {
    on = false;
    if (!pal.hidden) pal.hidden = true;
  };
  const pick = (fill: string): void => {
    input.value = fill;
    input.focus?.();
    draw();
  };
  const option = (label: string, said: string, fill: string): El => {
    const b = ui.el('button');
    b.type = 'button';
    b.appendChild(ui.el('b', '', label));
    b.appendChild(ui.el('span', '', said));
    b.addEventListener('pointerdown', (ev) => {
      ev?.preventDefault?.();
      pick(fill);
    });
    b.addEventListener('click', () => pick(fill));
    return b;
  };
  function draw(): void {
    if (!on) return;
    ui.clear(pal);
    const args = argSuggestions(input.value, places(), items());
    for (const [fill, said] of args) pal.appendChild(option(fill.trim(), said, fill));
    if (!args.length && help && !input.value.includes(' ')) {
      for (const g of paletteMatch(help, input.value, 12)) {
        pal.appendChild(ui.el('div', 'ph', g.tier === 'front' ? 'commands' : 'more commands'));
        for (const c of g.items) pal.appendChild(option(`!${c.name}${c.syntax ? ` ${c.syntax}` : ''}`, c.help ?? '', `!${c.name} `));
      }
    }
    pal.hidden = !pal.firstChild;
  }
  input.addEventListener('focus', () => {
    on = true;
    void load();
    draw();
  });
  input.addEventListener('input', () => {
    on = true;
    draw();
  });
  input.addEventListener('blur', () => env.setTimeout(hide, 150));
  ui.need('cmdform').addEventListener('submit', (ev) => {
    ev?.preventDefault?.();
    const c = barCommand(input.value, help ? help.map((h) => h.name) : null);
    if (!c) return;
    input.value = '';
    hide();
    page.preview(c.plain ? { title: 'Plain words', cmd: c.cmd, checks: [['info', 'Not a command it knows, so it plans it first: the plan comes back as a reply, and !yes runs it.']] } : { title: c.cmd, cmd: c.cmd });
  });

  return {
    setHelp: (cmds) => {
      help ??= cmds;
    },
    hidePalette: hide,
  };
}
