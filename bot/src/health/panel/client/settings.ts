// docs/panel.md "Settings" (decision 0156): the !set rows the server rendered by group, the first ones in the Settings
// tab and every other in Advanced, All settings: switches sent when flipped, numbers / text sent with Enter or `set`, a
// select for word choices, Reset when the value differs from the default, the changed-only and search filters (All
// settings), and the mode buttons (the preview says what a mode would change, then `!mode <name>`). Every action is
// one chat command; only the owner changes settings (the page greys them for anyone else, the server refuses).
import { orElse, type El } from './dom.ts';
import { modeChanges, modeOf, setCommand, settingActions, settingVisible, type ModeDef } from './menu.ts';
import { OWNER_TOPIC } from '../shared.ts';
import type { Lite, Page } from './page.ts';
import type { CheckKind } from './preview.ts';

interface Row {
  tr: El;
  /** A Settings tab row: never filtered. */
  front: boolean;
  key: string;
  def: string;
  kind: string;
  group: string;
  description: string;
}

export function setupSettings(page: Page): (s: Lite) => void {
  const { ui } = page;
  const doc = ui.doc;
  const modes = JSON.parse(orElse(ui.$('modes-data')?.textContent, '[]')) as ModeDef[];
  const vals: Record<string, string> = {};
  const rows: Row[] = [];
  for (const tr of doc.querySelectorAll('#settings-front tr[data-row]')) rows.push({ tr, front: true, key: tr.dataset.row!, def: tr.dataset.def ?? '', kind: tr.dataset.kind ?? 'text', group: tr.dataset.group ?? '', description: tr.textContent ?? '' });
  for (const tr of doc.querySelectorAll('#settings tr[data-row]')) rows.push({ tr, front: false, key: tr.dataset.row!, def: tr.dataset.def ?? '', kind: tr.dataset.kind ?? 'text', group: tr.dataset.group ?? '', description: tr.textContent ?? '' });
  const groups = [...doc.querySelectorAll('#settings tr[data-grp]')];
  const changedOnly = ui.need('set-changed');
  const search = ui.need('set-q');
  const inputOf = (key: string): El | null => doc.querySelector(`[data-key="${key}"]:not(button)`);

  function filter(): void {
    const shown: Record<string, boolean> = {};
    for (const r of rows) {
      const v = vals[r.key];
      const ch = v !== undefined && v !== r.def;
      if (r.tr.classList.contains('changed') !== ch) r.tr.classList.toggle('changed', ch);
      const rb = r.tr.querySelector('button.reset');
      if (rb && rb.hidden !== !ch) rb.hidden = !ch;
      if (r.front) continue;
      const vis = settingVisible(r, v ?? r.def, !!changedOnly.checked, search.value || '');
      if (r.tr.hidden !== !vis) r.tr.hidden = !vis;
      if (vis) shown[r.group] = true;
    }
    for (const g of groups) {
      const h = !shown[g.dataset.grp ?? ''];
      if (g.hidden !== h) g.hidden = h;
    }
  }
  changedOnly.addEventListener('change', filter);
  search.addEventListener('input', filter);

  for (const r of rows) {
    const inp = inputOf(r.key);
    if (inp && (inp.type === 'checkbox' || inp.tagName === 'SELECT')) inp.addEventListener('change', () => void page.send(setCommand(r.key, r.kind, inp.type === 'checkbox' ? inp.checked : inp.value), true));
    else if (inp) {
      inp.addEventListener('input', () => {
        inp.dataset.dirty = '1';
      });
      inp.addEventListener('keydown', (ev) => {
        if (ev?.key === 'Enter') {
          delete inp.dataset.dirty;
          void page.send(setCommand(r.key, r.kind, inp.value), true);
        }
      });
    }
    r.tr.querySelector('button.reset')?.addEventListener('click', () => {
      const a = settingActions(r.key, vals[r.key], r.def)[0];
      if (a?.cmd) {
        if (inp) delete inp.dataset.dirty;
        void page.send(a.cmd, true);
      }
    });
  }
  for (const b of doc.querySelectorAll('button.setbtn'))
    b.addEventListener('click', () => {
      const inp = inputOf(b.dataset.key ?? '');
      if (!inp) return;
      delete inp.dataset.dirty;
      void page.send(setCommand(b.dataset.key ?? '', 'text', inp.value), true);
    });
  for (const b of doc.querySelectorAll('button.mode'))
    b.addEventListener('click', () => {
      const m = b.dataset.mode ?? '';
      const d = modeChanges(modes, m, vals);
      const checks: [CheckKind, string][] = d.length ? d.map((x): [CheckKind, string] => ['info', `${x.key}: ${x.from} -> ${x.to}`]) : [['info', `the settings already match ${m}`]];
      page.preview({ title: `Mode ${m}`, cmd: `!mode ${m}`, checks });
    });

  function take(rs: Lite['settings']): void {
    for (const r of rs) {
      vals[r.key] = r.value;
      const src = doc.querySelector(`[data-src="${r.key}"]`);
      if (src && src.textContent !== r.source) src.textContent = r.source;
      const inp = inputOf(r.key);
      if (!inp || doc.activeElement === inp || inp.dataset.dirty) continue;
      if (inp.type === 'checkbox') {
        if (inp.checked !== (r.value === 'on')) inp.checked = r.value === 'on';
      } else if (inp.value !== r.value) inp.value = r.value;
    }
  }
  // an owner's settings (not in the shared state)
  page.listen(OWNER_TOPIC, (data) => {
    const m = JSON.parse(data) as { snap?: { settings: Lite['settings'] }; settings?: Lite['settings'] };
    take(m.snap?.settings ?? m.settings ?? []);
    filter();
  });
  return (s) => {
    take(s.settings);
    filter();
    const now = modeOf(modes, vals);
    ui.text('mode-now', now);
    for (const b of doc.querySelectorAll('button.mode')) {
      const on = b.dataset.mode === now;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
    }
  };
}
