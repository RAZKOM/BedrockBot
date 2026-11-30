// The notifications (docs/away.md "Notifications"; decision 0156 put the switches in Advanced, Diagnostics): the
// bot's `notify` switch, this device's switch, what the browser allows; a new note becomes a system notification where
// the browser allows one, else a tone, each once. And the Discord lines (GET /api/away, the same words as `!notify`
// and `!discord`), read while Advanced shows.
import { AWAY_DISCORD_MS, AWAY_PATH, NOTE_FRESH_MS, NOTED_KEY, NOTIFY_KEY, type AwayDiscord, type PanelAway } from '../shared.ts';
import { why, type El, type NotifyLike } from './dom.ts';
import type { Page } from './page.ts';
import type { Views } from './views.ts';

/** What this device can do with notifications, in words (Diagnostics' line). */
export function deviceText(n: NotifyLike | undefined, on: boolean): string {
  const open = 'While the page is open, the banner and the tab title show what waits';
  if (!n) return `${open}; this browser shows no notifications.`;
  if (!n.secure) return `This page is http on a LAN or VPN address: browsers allow notifications only on a secure page (https, or localhost on the bot's machine), so none can show here. ${open}${on ? ', with a tone (tap the switch once to allow sound)' : ''}.`;
  const p = n.permission();
  if (p === 'unsupported') return `This browser has no notifications. ${open}.`;
  if (p === 'denied') return `The browser blocks notifications for this page (its site settings). ${open}.`;
  if (!on) return 'Turn the switch on to get the alerts and questions as notifications on this device while the page is open.';
  if (p === 'default') return 'Tap the switch again to let the browser ask.';
  return 'Notifications on for this device while a panel page is open (in a tab or the background); a closed page gets none.';
}

/**
 * the Discord lines of Diagnostics, from GET /api/away (the same words as `!notify` and `!discord`): the
 * webhook's line and the bot's, each without its `discord: ` / `discord bot: ` head (the section says it).
 */
export function discordRows(a: AwayDiscord | null): { what: string; text: string }[] {
  if (!a) return [];
  const rows: { what: string; text: string }[] = [];
  if (a.discord) rows.push({ what: 'webhook', text: a.discord.replace(/^discord:\s*/, '') });
  for (const l of a.discordBot ?? []) rows.push({ what: 'bot', text: l.replace(/^discord bot:\s*/, '') });
  return rows;
}

export function setupNotify(page: Page, views: Views): (a: PanelAway) => void {
  const { ui } = page;
  const env = ui.env;
  const el = (id: string): El => ui.need(id);
  /** The newest note ts already shown (stored, so a reload does not ping again). */
  let noted = Number(ui.store.get(NOTED_KEY) ?? 'NaN');
  const deviceOn = (): boolean => ui.store.get(NOTIFY_KEY) === '1';
  const send = (cmd: string): void => void page.send(cmd, true);

  const botSw = el('aw-bot');
  const devSw = el('aw-dev');
  devSw.checked = deviceOn();
  botSw.addEventListener('change', () => send(`!set notify ${botSw.checked ? 'on' : 'off'}`));
  devSw.addEventListener('change', () => {
    ui.store.set(NOTIFY_KEY, devSw.checked ? '1' : null);
    const n = env.notify;
    if (devSw.checked && n) {
      n.unlock(); // the tap allows the tone
      if (n.secure && n.permission() === 'default') void n.request().then(() => ui.text('aw-note', deviceText(n, deviceOn())));
    }
    ui.text('aw-note', deviceText(n, deviceOn()));
  });
  ui.text('aw-note', deviceText(env.notify, deviceOn()));

  /** New notes: a system notification where it may show, else a tone; each once (NOTED_KEY). */
  function ping(a: PanelAway): void {
    const newest = a.notes.reduce((m, n) => Math.max(m, n.ts), 0);
    if (!Number.isFinite(noted)) {
      noted = newest; // the first look on this browser: what is there is listed, not pinged
      ui.store.set(NOTED_KEY, String(noted));
      return;
    }
    const fresh = a.notes.filter((n) => n.ts > noted && Date.now() - n.ts < NOTE_FRESH_MS);
    if (newest > noted) {
      noted = newest;
      ui.store.set(NOTED_KEY, String(noted));
    }
    if (!a.notify || !deviceOn() || !fresh.length) return;
    const n = env.notify;
    for (const x of fresh) {
      if (!n) continue;
      void n.show(x.title, x.body, `bb-${x.kind}`).then((ok) => {
        if (!ok) n.beep();
      });
    }
  }

  // ---- Discord (the webhook and the bot), read while Advanced shows: never in the streamed state
  let discordT: unknown;
  let discordOn = false;
  function renderDiscord(a: AwayDiscord | null, failed?: string): void {
    const box = el('aw-discord');
    const rows = discordRows(a);
    const sig = failed ? `x:${failed}` : rows.map((r) => `${r.what}:${r.text}`).join('\n');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    ui.clear(box);
    for (const r of rows) {
      const d = ui.el('div', 'awl');
      d.appendChild(ui.el('b', '', `${r.what} `));
      d.appendChild(ui.el('span', '', r.text));
      box.appendChild(d);
    }
    if (failed) box.appendChild(ui.el('div', 'muted small', `not loaded (${failed})`));
    else if (!rows.length) box.appendChild(ui.el('div', 'muted small', 'neither the webhook nor the bot is wired in this bot'));
  }
  let discordBusy = false;
  const loadDiscord = (): void => {
    discordT = undefined;
    if (!discordOn || discordBusy) return;
    discordBusy = true;
    void env
      .fetch(AWAY_PATH, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`${AWAY_PATH} ${r.status}`);
        renderDiscord((await r.json()) as AwayDiscord);
      })
      .catch((e: unknown) => renderDiscord(null, why(e)))
      .finally(() => {
        discordBusy = false;
        if (discordOn) discordT ??= env.setTimeout(loadDiscord, AWAY_DISCORD_MS);
      });
  };

  views.on(() => {
    const dc = views.shows('advanced');
    if (dc === discordOn) return;
    discordOn = dc;
    if (!dc && discordT !== undefined) {
      env.clearTimeout(discordT);
      discordT = undefined;
    }
    if (dc) discordT ??= env.setTimeout(loadDiscord, 0);
  });

  return (a) => {
    botSw.checked = a.notify;
    ping(a);
  };
}
