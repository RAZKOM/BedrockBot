// docs/panel.md "Advanced": the connection dot and name of the strip, Diagnostics (Bot: saturation, time, position,
// weather, flight, milk, rockets, elytra, deaths; Connection, Fights, World memory, Planner), Processes (the stack
// with Stop per user process, the raw status line) and the bot chat in Activity. Each node is written only when its
// text or (for the stack) its signature changed.
import { CHAT_TOPIC, type PanelChatLine } from '../shared.ts';
import { atBottom, dur, nice, num } from './dom.ts';
import { stackActions } from './menu.ts';
import type { Lite, Page } from './page.ts';

/** Bot-chat lines a page keeps (the server's CHAT_KEEP). */
const CHAT_SHOW = 100;

export function setupCards(page: Page): (s: Lite) => void {
  const { ui } = page;
  const { text } = ui;

  function header(s: Lite): void {
    const dot = ui.need('dot');
    const dc = `dot${s.bot.healthy ? ' ok' : ''}`;
    if (dot.className !== dc) dot.className = dc;
    text('botname', s.bot.name || 'BedrockBot');
    text('conn', s.bot.state);
    text('server', s.bot.server);
    text('task', s.bot.task);
    text('ver', s.bot.gameVersion);
  }

  /** a goal row (page.ts kv `opt`) shows only with a value: a newcomer's card has no milk, rockets or elytra row. */
  function optRow(id: string, v: string | null | undefined): void {
    const off = v == null;
    for (const e of [ui.$(`${id}-k`), ui.$(id)]) if (e && e.hidden !== off) e.hidden = off;
    if (!off) text(id, v);
  }

  function vitals(s: Lite): void {
    const v = s.self;
    text('v-sat', v.saturation == null ? '-' : num(v.saturation, 1));
    const p = v.pos;
    text('v-pos', p ? `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}` : '-');
    text('v-dimension', v.dimension ?? '-');
    if (v.timeOfDay == null) text('v-time', '-');
    else {
      const h = (v.timeOfDay / 1000 + 6) % 24;
      const hh = Math.floor(h);
      const mm = Math.floor((h - hh) * 60);
      text('v-time', `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm} ${v.phase ?? ''}${v.day != null ? `, day ${v.day}` : ''} (${v.timeOfDay})`);
    }
    text('v-weather', v.weather ?? 'unknown');
    text('v-flight', v.flight ?? '-');
    optRow('v-milk', v.milk);
    optRow('v-rockets', v.rockets);
    optRow('v-elytra', v.elytra);
    text('v-deaths', v.deaths == null ? '-' : String(v.deaths));
    text('v-lastdeath', v.lastDeath ? `${v.lastDeath.cause}${v.lastDeath.messages.length ? ` (${v.lastDeath.messages.join(', ')})` : ''}, ${new Date(v.lastDeath.ts).toLocaleTimeString()}` : 'none');
  }

  let stackSig = '';
  function status(s: Lite): void {
    text('status', s.status.join('\n'));
    text('paused', s.paused ? 'Commands are held (!pause): Resume in the strip goes on.' : '');
    const sig = JSON.stringify(s.stack);
    if (sig === stackSig) return;
    stackSig = sig;
    const st = ui.need('stack');
    ui.clear(st);
    if (s.stack.length === 0) st.appendChild(ui.el('li', 'muted', 'no processes'));
    for (const e of s.stack) {
      const li = ui.el('li');
      li.appendChild(ui.el('span', `badge st-${e.state}`, e.state));
      li.appendChild(ui.el('b', '', ` ${e.name}`));
      li.appendChild(ui.el('span', 'muted small', ` ${e.kind}, priority ${e.priority}`));
      for (const a of stackActions(e)) {
        const b = ui.el('button', 'stopbtn', a.label);
        b.type = 'button';
        b.dataset.cmd = a.cmd;
        b.title = `${a.cmd} (ends every user command)`;
        b.dataset.need = 'member';
        b.addEventListener('click', () => page.preview({ title: `${a.label}: ${e.name}`, cmd: a.cmd!, danger: true }));
        li.appendChild(b);
      }
      li.appendChild(ui.el('div', 'small', `${e.line}${e.etaS != null ? `, eta ${dur(e.etaS)}` : ''}`));
      st.appendChild(li);
    }
  }

  function numbers(s: Lite): void {
    const c = s.combat;
    text('c-fights', c ? String(c.fights) : '-');
    text('c-kills', c ? String(c.kills) : '-');
    text('c-retargets', c ? String(c.retargets) : '-');
    text('c-flees', c ? String(c.flees) : '-');
    text('c-guard', c ? String(c.guardTriggers) : '-');
    text('c-damage', c ? `${c.damageTaken} in ${c.hits} hits` : '-');
    text('c-lasthit', c?.lastHit ? `${c.lastHit.damage}, ${dur(c.lastHit.agoS)} ago` : 'none');
    const m = s.memory;
    text('m-chests', m ? `${m.chests.known} known: ${m.chests.reachable} reachable, ${m.chests.unreachable} unreachable` : 'no world cache');
    text('m-read', m ? String(m.chests.read) : '-');
    text('m-herds', m ? `${m.herds} (${m.animals} animals)` : '-');
    text('m-forests', m ? String(m.forests) : '-');
    text('m-ores', m ? `${m.ores}${m.ores ? `: ${Object.entries(m.oreKinds).sort((a, b) => b[1] - a[1]).slice(0, 4).map((x) => `${x[1]} ${nice(x[0])}`).join(', ')}` : ''}` : '-');
    const p = s.planner;
    text('p-threads', p ? `${p.threads == null ? '-' : p.threads === 0 ? '0 (main thread)' : String(p.threads)}${p.running ? ', worker on' : ', no worker'}` : 'no planner');
    text('p-plans', p ? `${p.plans} (${p.interims} interims, ${p.results} results, ${p.failed} failed)` : '-');
    text('p-forward', p ? `${p.forwardMs} ms total, longest ${p.maxForwardMs} ms` : '-');
    text('p-crashes', p ? `${p.crashes} (${p.starts} starts)` : '-');
    const k = s.conn;
    text('k-server', k ? k.server : s.bot.server);
    text('k-version', k ? k.version : s.bot.gameVersion);
    text('k-state', k ? k.state : s.bot.state);
    text('k-uptime', k ? `${dur(k.uptimeS)}${k.sessionS != null ? `, session ${dur(k.sessionS)}` : ''}` : '-');
    text('k-reconnects', k ? `${k.reconnects} (${k.disconnects} disconnects)` : '-');
    text('k-kicks', k ? String(k.kicks) : '-');
    text('k-last', k?.lastDisconnect ?? 'none');
  }

  // docs/panel.md "The bot chat"
  let lines: PanelChatLine[] = [];
  function drawChat(): void {
    const ch = ui.need('chat');
    const follow = atBottom(ch);
    text('chat', lines.map((c) => `${new Date(c.ts).toLocaleTimeString()} ${c.text}${c.sent ? '' : '  (not sent to the game)'}`).join('\n'));
    if (follow) ch.scrollTop = ch.scrollHeight;
  }
  function takeChat(ls: readonly PanelChatLine[], whole: boolean): void {
    lines = whole ? [...ls] : [...lines, ...ls.filter((l) => !lines.some((x) => x.id === l.id))];
    if (lines.length > CHAT_SHOW) lines = lines.slice(-CHAT_SHOW);
    drawChat();
  }
  page.listen(CHAT_TOPIC, (data) => {
    const m = JSON.parse(data) as { snap?: PanelChatLine[] } & Partial<PanelChatLine>;
    if (m.snap) takeChat(m.snap, true);
    else if (typeof m.id === 'number') takeChat([m as PanelChatLine], false);
  });
  function chat(s: Lite): void {
    if (s.chat) takeChat(s.chat, true); // the stream's state carries none: the chat topic does
  }

  return (s) => {
    header(s);
    vitals(s);
    status(s);
    numbers(s);
    chat(s);
  };
}
