// Advanced, Access (decision 0156; the sign-in itself is the server's): the signed-in devices (GET /api/devices) with
// Sign out (POST /api/devices/revoke), and Approve: a device that shows a sign-in code is signed in from here (POST
// /api/devices/approve). Read while Access shows. Before roles and devices exist the list says so (a 404).
import { DEVICES_PATH } from '../shared.ts';
import { dur, why, type El } from './dom.ts';
import type { Page } from './page.ts';
import type { Views } from './views.ts';

export interface DeviceRow {
  /** The device's id (or its name, where the server keys them by name). */
  id: string;
  name?: string;
  player?: string;
  role?: string;
  lastSeen?: number;
  current?: boolean;
}

/** GET /api/devices answers a list or `{ devices: [...] }`. */
export const devicesOf = (v: unknown): DeviceRow[] => {
  const list = Array.isArray(v) ? v : Array.isArray((v as { devices?: unknown })?.devices) ? (v as { devices: unknown[] }).devices : [];
  return list.filter((d): d is DeviceRow => typeof (d as DeviceRow)?.id === 'string' || typeof (d as DeviceRow)?.name === 'string').map((d) => ({ ...d, id: d.id ?? d.name ?? '' }));
};

export function setupAccess(page: Page, views: Views): void {
  const { ui } = page;
  const env = ui.env;
  const body = ui.need('ac-devs');
  const code = ui.need('ac-code');
  let shown = false;

  const post = (path: string, data: Record<string, string>): Promise<string> =>
    env
      .fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(data) })
      .then(async (r) => {
        const t = await r.text();
        let msg: string;
        try {
          const j = JSON.parse(t) as { error?: string; message?: string };
          msg = j.error ?? j.message ?? '';
        } catch {
          msg = t;
        }
        return r.ok ? msg || 'done' : r.status === 404 ? 'this bot has no device sign-in yet' : `refused: ${msg || r.status}`;
      })
      .catch((e: unknown) => `error: ${why(e)}`);

  function row(d: DeviceRow): El {
    const tr = ui.el('tr');
    tr.dataset.device = d.id;
    for (const t of [d.current ? `${d.name ?? d.id} (this browser)` : (d.name ?? d.id), d.player ?? '-', d.role ?? '-', d.lastSeen ? `${dur(Math.max(0, Date.now() - d.lastSeen) / 1000)} ago` : '-']) tr.appendChild(ui.el('td', '', t));
    const td = ui.el('td');
    if (!d.current) {
      const b = ui.el('button', 'btn small', 'Sign out');
      b.type = 'button';
      b.dataset.need = 'owner';
      b.addEventListener('click', () => {
        void post(`${DEVICES_PATH}/revoke`, { id: d.id, name: d.name ?? d.id }).then((m) => {
          ui.text('ac-reply', `sign out ${d.name ?? d.id}: ${m}`);
          load();
        });
      });
      td.appendChild(b);
    }
    tr.appendChild(td);
    return tr;
  }
  function load(): void {
    void env
      .fetch(DEVICES_PATH, { cache: 'no-store', credentials: 'same-origin' })
      .then(async (r) => {
        ui.clear(body);
        if (r.status === 404) {
          body.appendChild(ui.el('tr', 'muted', 'No device sign-in on this bot yet: the browser here uses the token.'));
          return;
        }
        if (!r.ok) throw new Error(`${DEVICES_PATH} ${r.status}`);
        const list = devicesOf(await r.json());
        for (const d of list) body.appendChild(row(d));
        if (!list.length) body.appendChild(ui.el('tr', 'muted', 'no device signed in'));
      })
      .catch((e: unknown) => ui.text('ac-reply', `the devices did not load (${why(e)})`));
  }
  ui.need('ac-approve').addEventListener('click', () => {
    const c = code.value.trim().toUpperCase();
    if (!c) return;
    ui.text('ac-reply', `approve ${c}: ...`);
    void post(`${DEVICES_PATH}/approve`, { code: c }).then((m) => {
      ui.text('ac-reply', `approve ${c}: ${m}`);
      code.value = '';
      load();
    });
  });
  views.on(() => {
    const now = views.shows('advanced') && ui.doc.documentElement.dataset.sub === 'access';
    if (now && !shown) load();
    shown = now;
  });
}
