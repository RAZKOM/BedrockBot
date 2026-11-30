// Advanced, Access (decision 0156; the sign-in itself is the server's, decision 0155): the signed-in devices (GET
// /api/devices: every device for an owner, a member's own) with Sign out (POST /api/devices/revoke), and Approve: a
// device that shows a sign-in code is signed in from here (POST /api/devices/approve). Approving is two steps, as in the
// game: the code first shows what it would sign in (the browser, its address, when it asked, the role), and Confirm
// sends the same code again within 2 minutes. Read while Access shows. Decision 0158: the owner's Discord list (GET
// /api/discord/people) with Remove, and Add with a role; both go through the preview as `!discord add|remove`.
import { DEVICES_PATH, DISCORD_PEOPLE_PATH } from '../shared.ts';
import { dur, why, type El } from './dom.ts';
import type { Page } from './page.ts';
import type { Views } from './views.ts';

export interface DeviceRow {
  /** The device's id (the server keys them by name: `id` and `name` are the same word). */
  id: string;
  name?: string;
  label?: string;
  player?: string;
  role?: string;
  lastSeen?: number;
  current?: boolean;
}

/** GET /api/devices answers `{ devices: [...] }` (a bare list is taken too). */
export const devicesOf = (v: unknown): DeviceRow[] => {
  const list = Array.isArray(v) ? v : Array.isArray((v as { devices?: unknown })?.devices) ? (v as { devices: unknown[] }).devices : [];
  return list.filter((d): d is DeviceRow => typeof (d as DeviceRow)?.id === 'string' || typeof (d as DeviceRow)?.name === 'string').map((d) => ({ ...d, id: d.id ?? d.name ?? '' }));
};

/** A Discord person of GET /api/discord/people. */
export interface PersonRow {
  id: string;
  name?: string | null;
  role?: string;
  player?: string | null;
}

/** GET /api/discord/people answers `{ people: [...] }`. */
export const peopleOf = (v: unknown): PersonRow[] => {
  const list = (v as { people?: unknown })?.people;
  return Array.isArray(list) ? list.filter((p): p is PersonRow => typeof (p as PersonRow)?.id === 'string') : [];
};

/** A code as typed (`123 456`, `123-456`): its digits. */
export const codeOf = (typed: string): string => typed.replace(/[\s-]/g, '');

/** The answer of POST /api/devices/approve. */
export interface Approval {
  ok: boolean;
  /** false: the preview (what the code would sign in); Confirm sends the same code again. */
  confirmed?: boolean;
  message?: string;
  error?: string;
}

export function setupAccess(page: Page, views: Views): void {
  const { ui } = page;
  const env = ui.env;
  const body = ui.need('ac-devs');
  const code = ui.need('ac-code');
  const approve = ui.need('ac-approve');
  const confirm = ui.need('ac-confirm');
  const roleSel = ui.$('ac-role');
  const dc = ui.need('ac-dc');
  const dwho = ui.need('ac-dwho');
  const drole = ui.need('ac-drole');
  let shown = false;
  /** The code whose preview shows (Confirm sends it again), else null. */
  let pending: string | null = null;

  const post = <T extends { error?: string; message?: string }>(path: string, data: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: T | null; text: string }> =>
    env
      .fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(data) })
      .then(async (r) => {
        const t = await r.text();
        let b: T | null;
        try {
          b = JSON.parse(t) as T;
        } catch {
          b = null;
        }
        return { ok: r.ok, status: r.status, body: b, text: t };
      });
  const said = (r: { ok: boolean; status: number; body: { error?: string; message?: string } | null; text: string }): string =>
    r.ok ? (r.body?.message ?? 'done') : `refused: ${r.body?.error ?? (r.text || r.status)}`;

  function row(d: DeviceRow): El {
    const tr = ui.el('tr');
    tr.dataset.device = d.id;
    const name = d.name ?? d.id;
    for (const t of [d.current ? `${name} (this browser)` : name, d.player ?? '-', d.role ?? '-', d.lastSeen ? `${dur(Math.max(0, Date.now() - d.lastSeen) / 1000)} ago` : '-']) tr.appendChild(ui.el('td', '', t));
    const td = ui.el('td');
    const b = ui.el('button', 'btn small', d.current ? 'Sign out here' : 'Sign out');
    b.type = 'button';
    b.title = d.label ? `${d.label}: sign it out` : 'sign it out';
    b.addEventListener('click', () => {
      void post(`${DEVICES_PATH}/revoke`, { id: d.id, name })
        .then((r) => {
          ui.text('ac-reply', `sign out ${name}: ${said(r)}`);
          if (d.current && r.ok) env.location.href = '/'; // this browser: back to the sign-in page
          else load();
        })
        .catch((e: unknown) => ui.text('ac-reply', `sign out ${name}: error: ${why(e)}`));
    });
    td.appendChild(b);
    tr.appendChild(td);
    return tr;
  }
  function load(): void {
    void env
      .fetch(DEVICES_PATH, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`${DEVICES_PATH} ${r.status}`);
        ui.clear(body);
        const list = devicesOf(await r.json());
        for (const d of list) body.appendChild(row(d));
        if (!list.length) body.appendChild(ui.el('tr', 'muted', 'no device signed in'));
      })
      .catch((e: unknown) => ui.text('ac-reply', `the devices did not load (${why(e)})`));
  }
  // decision 0158: the Discord people, the owner's (a member's page has no such list: 403)
  function loadPeople(): void {
    void env
      .fetch(DISCORD_PEOPLE_PATH, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) return;
        ui.clear(dc);
        const list = peopleOf(await r.json());
        for (const p of list) {
          const tr = ui.el('tr');
          for (const t of [p.name ? `${p.name} (...${p.id.slice(-4)})` : `...${p.id.slice(-4)}`, p.player ?? '-', p.role ?? '-']) tr.appendChild(ui.el('td', '', t));
          const td = ui.el('td');
          const b = ui.el('button', 'btn small', 'Remove');
          b.type = 'button';
          b.addEventListener('click', () => {
            page.preview({ title: 'Take this person off the bot on Discord', cmd: `!discord remove ${p.id}`, checks: [['info', 'They may no longer command the bot from Discord; their panel devices are signed out.']] });
            env.setTimeout(loadPeople, 4000);
          });
          td.appendChild(b);
          tr.appendChild(td);
          dc.appendChild(tr);
        }
        if (!list.length) dc.appendChild(ui.el('tr', 'muted', 'nobody yet: add someone below, or a player types /link <gamertag> in Discord'));
      })
      .catch(() => undefined);
  }
  ui.need('ac-dadd').addEventListener('click', () => {
    const who = dwho.value.trim().replace(/\s+/g, '');
    if (!who) return;
    const role = drole.value === 'owner' ? 'owner' : 'member';
    page.preview({ title: 'Let a Discord user command the bot', cmd: `!discord add ${who} ${role}`, checks: [['info', `They may command the bot from Discord as ${role === 'owner' ? 'an owner' : 'a member'} and get a panel sign-in code by Discord.`]] });
    env.setTimeout(loadPeople, 4000);
  });
  const setPending = (c: string | null): void => {
    pending = c;
    confirm.hidden = c === null;
  };
  const send = (c: string, confirmed: boolean): void => {
    const role = roleSel?.value; // the server gives at most the approver's own role
    ui.text('ac-reply', `${confirmed ? 'confirm' : 'approve'} ${c}: ...`);
    void post<Approval>(`${DEVICES_PATH}/approve`, { code: c, ...(role ? { role } : {}), ...(confirmed ? { confirm: true } : {}) })
      .then((r) => {
        if (r.ok && r.body?.confirmed === false) {
          // the preview: what the code would sign in; Confirm (or the same code again) lets it in
          ui.text('ac-reply', r.body.message ?? 'confirm to sign it in');
          setPending(c);
          return;
        }
        ui.text('ac-reply', `${c}: ${said(r)}`);
        setPending(null);
        if (r.ok) {
          code.value = '';
          load();
        }
      })
      .catch((e: unknown) => {
        ui.text('ac-reply', `${c}: error: ${why(e)}`);
        setPending(null);
      });
  };
  approve.addEventListener('click', () => {
    const c = codeOf(code.value);
    if (!c) return;
    send(c, pending === c);
  });
  confirm.addEventListener('click', () => {
    if (pending) send(pending, true);
  });
  code.addEventListener('input', () => {
    if (pending !== null && codeOf(code.value) !== pending) setPending(null); // another code: its own preview first
  });
  setPending(null);
  views.on(() => {
    const now = views.shows('advanced') && ui.doc.documentElement.dataset.sub === 'access';
    if (now && !shown) {
      load();
      loadPeople();
    }
    shown = now;
  });
}
