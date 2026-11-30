// docs/panel.md "Interaction": the toast (a reply, wherever the page is scrolled) and the context menu: one
// floating list of what can be done with a cell or a process; a command opens the preview (decision 0156), so a
// destructive one is a red Run now there, and a waypoint asks its name in the preview.
import type { El, Ev } from './dom.ts';
import type { MenuAction } from './menu.ts';
import type { Page } from './page.ts';

export function setupPopup(page: Page, onEscape: () => void): void {
  const { ui } = page;
  const root = ui.doc.documentElement;
  let toastT: unknown = 0;
  page.toast = (t) => {
    const e = ui.need('toast');
    e.textContent = t;
    e.hidden = false;
    ui.env.clearTimeout(toastT);
    toastT = ui.env.setTimeout(() => {
      e.hidden = true;
    }, 5000);
  };

  const menu = ui.need('menu');
  let key: string | null = null;
  const closeMenu = (): void => {
    if (!menu.hidden) menu.hidden = true;
    key = null;
  };
  const placeMenu = (x: number, y: number, n: number): void => {
    const W = root.clientWidth || 360;
    const H = root.clientHeight || 640;
    menu.style.left = `${Math.max(4, Math.min(x, W - 236))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, H - 44 * (n + 1) - 8))}px`;
  };
  const act = (a: MenuAction, title: string, local?: (a: MenuAction) => void): void => {
    closeMenu();
    if (!a.cmd) {
      local?.(a);
      return;
    }
    page.preview({ title: `${a.label}: ${title}`, cmd: a.cmd, ...(a.confirm ? { danger: true } : {}), ...(a.prompt ? { name: a.prompt } : {}) });
  };
  page.openMenu = (k, title, actions, x, y, local) => {
    ui.clear(menu);
    key = k;
    menu.appendChild(ui.el('div', 'mt', title));
    // the bot is not in the game: only local actions (a box's contents); the rest come back when it spawns
    if (!page.link.actions) {
      const n = actions.length;
      actions = actions.filter((a) => !a.cmd);
      if (n > actions.length) menu.appendChild(ui.el('div', 'note', `${page.link.title || 'not in the game'}: actions come back when the bot has spawned`));
    } else if (!actions.length) menu.appendChild(ui.el('div', 'mt', 'no action for this'));
    for (const a of actions) {
      const b: El = ui.el('button', `mi${a.confirm ? ' danger' : ''}`, a.label);
      b.type = 'button';
      b.dataset.act = a.id;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        act(a, title, local);
      });
      menu.appendChild(b);
    }
    menu.hidden = false;
    placeMenu(x, y, actions.length);
  };
  page.closeMenu = closeMenu;
  page.menuKey = () => key;
  ui.doc.addEventListener('click', (ev?: Ev) => {
    const t = ev?.target;
    if (menu.hidden || !t || menu.contains?.(t) || t.closest?.('.cell, #mapcv')) return;
    closeMenu();
  });
  ui.doc.addEventListener('keydown', (ev?: Ev) => {
    if (ev?.key === 'Escape') {
      closeMenu();
      onEscape();
    }
  });
}
