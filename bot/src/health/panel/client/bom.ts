// Track DG6 (docs/panel.md "Designs", decision 0170 addendum 4): a design's materials as a table on the Designs screen:
// each kind with its picture and plain name, how many it needs, carries, has at home and misses, and how the bot gets
// the missing ones (with the minutes where the pace is known), the missing kinds first, the total over it. A tap on a
// kind marks its cells in the 3D view (a second tap clears it). For an owner each missing kind offers a swap: the stored
// kinds of its shape first (`stone brick stairs: 140 stored`), then every kind of that shape (`!design swap <name>
// <block> with <block>`); "Use stored kinds" swaps every missing kind for a stored one that holds the count (`!design
// swap <name> stored`). Each swap is a new version, so `!design use` goes back. The table is asked again (GET
// /api/designs/bill) when the topic's `stock` number changes: the bot's inventory or the home chests changed.
import { DESIGN_BILL_PATH, type BillRowView, type DesignBillView, type DesignView } from '../shared.ts';
import { nice, why, type El } from './dom.ts';
import type { Page } from './page.ts';

/** A count with its thousands apart (`1 448`), as the bot's replies say it. */
export const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** ` (about 6 min)` after a missing kind's way of getting it (nothing when the pace is not known). */
export const minsText = (m: number | null): string => (m === null || m <= 0 ? '' : m < 1 ? ' (under a minute)' : ` (about ${Math.round(m)} min)`);

/** The table's columns: class, heading (a phone leaves `dg-bc` out and puts `dg-bhow` under its row). */
const COLUMNS = [['dg-bk', 'block'], ['dg-bn', 'need'], ['dg-bn dg-bc', 'carried'], ['dg-bn dg-bh', 'at home'], ['dg-bn dg-bm', 'missing'], ['dg-bhow', 'how I get it']] as const;

/** A swap's choices for a missing kind: its stored offers first, then every other kind of its shape. */
export function swapChoices(r: Pick<BillRowView, 'offers' | 'blocks' | 'shape' | 'need'>, shapes: Readonly<Record<string, readonly string[]>>, names: Readonly<Record<string, string>> = {}): { stored: [string, string][]; any: string[] } {
  const stored = r.offers.map(([b, have]): [string, string] => [b, `${names[b] ?? nice(b)}: ${num(have)} stored${have < r.need ? `, ${num(r.need - have)} short` : ''}`]);
  const any = (shapes[r.shape] ?? []).filter((x) => !r.blocks.includes(x) && !r.offers.some(([o]) => o === x));
  return { stored, any };
}

export interface Bom {
  /** Show a view's table (its `bom`; none for a preset). */
  render(v: DesignView): void;
  /** The tapped row's block kinds (null: none tapped). */
  marked(): string[] | null;
  unmark(): void;
  /** The topic's stock number now: a table made at another is asked again. */
  stock(n: number): void;
}

export function createBom(page: Page, get: <T>(url: string) => Promise<T>, shown: () => DesignView | null, remark: () => void): Bom {
  const { ui } = page;
  const t = ui.need('dg-bomt');
  const all = ui.need('dg-swapall');
  let bill: DesignBillView | null = null;
  let mark: string | null = null;
  let asked = 0;

  function render(v: DesignView): void {
    bill = v.bom;
    ui.clear(t);
    const cur = v.versions.find((x) => x.current);
    const current = !cur || cur.rev === v.rev;
    all.hidden = !bill || !current || !bill.rows.some((r) => r.missing > 0 && (r.offers[0]?.[1] ?? 0) >= r.need);
    t.hidden = !bill?.rows.length;
    if (!bill) return;
    const head = ui.el('div', 'dg-br hd');
    for (const [c, txt] of COLUMNS) head.appendChild(ui.el('span', c, txt));
    t.appendChild(head);
    for (const r of bill.rows) t.appendChild(row(v, r, current, bill));
  }

  function row(v: DesignView, r: BillRowView, current: boolean, b: DesignBillView): El {
    const out = ui.el('div', `dg-br${r.missing ? ' miss' : ''}${mark === r.item ? ' on' : ''}`);
    out.setAttribute('role', 'row');
    const k = ui.el('span', 'dg-bk');
    k.setAttribute('role', 'button');
    k.setAttribute('tabindex', '0');
    k.setAttribute('title', 'mark its blocks in the view');
    if (page.last.icons) {
      const img = ui.el('img');
      img.setAttribute('alt', '');
      img.addEventListener('error', () => {
        img.hidden = true;
      });
      img.setAttribute('src', `/icons/${r.item}.png`);
      k.appendChild(img);
    }
    k.appendChild(ui.el('span', undefined, r.name));
    const tap = (): void => {
      mark = mark === r.item ? null : r.item;
      render(v);
      remark();
    };
    k.addEventListener('click', tap);
    k.addEventListener('keydown', (e) => {
      if (e?.key === 'Enter' || e?.key === ' ') tap();
    });
    out.appendChild(k);
    out.appendChild(ui.el('span', 'dg-bn', num(r.need)));
    out.appendChild(ui.el('span', 'dg-bn dg-bc', r.carried ? num(r.carried) : '-'));
    out.appendChild(ui.el('span', 'dg-bn dg-bh', r.home ? num(r.home) : '-'));
    out.appendChild(ui.el('span', 'dg-bn dg-bm', r.missing ? num(r.missing) : '-'));
    const how = ui.el('span', 'dg-bhow', r.missing ? `${r.words}${minsText(r.mins)}` : r.home ? 'brought from home' : 'carried');
    if (r.missing && current) how.appendChild(swap(v, r, b));
    out.appendChild(how);
    return out;
  }

  /** A missing kind's swap (an owner's): the stored kinds of its shape first, then every kind of it. */
  function swap(v: DesignView, r: BillRowView, b: DesignBillView): El {
    const f = ui.el('div', 'dg-swap');
    f.dataset.need = 'owner';
    const sel = ui.el('select');
    sel.setAttribute('aria-label', `swap ${r.name} for`);
    const opt = (value: string, label: string, off = false): void => {
      const o = ui.el('option', undefined, label);
      o.setAttribute('value', value);
      if (off) o.setAttribute('disabled', '');
      sel.appendChild(o);
    };
    const c = swapChoices(r, b.shapes, b.names);
    opt('', `swap ${r.name} for ...`);
    for (const [blk, label] of c.stored) opt(blk, label);
    if (c.any.length) {
      opt('', '-- any kind of this shape --', true);
      for (const x of c.any) opt(x, b.names[x] ?? nice(x));
    }
    const go = ui.el('button', 'btn small', 'Swap');
    go.setAttribute('type', 'button');
    go.addEventListener('click', () => {
      if (sel.value) void page.send(`!design swap ${v.name} ${r.blocks[0] ?? r.item} with ${sel.value}`, true);
    });
    f.appendChild(sel);
    f.appendChild(go);
    return f;
  }

  all.addEventListener('click', () => {
    const v = shown();
    if (v?.kind === 'design') void page.send(`!design swap ${v.name} stored`, true);
  });

  /** The open design's table asked again (the chests changed): the table only, the view stays. */
  async function refresh(): Promise<void> {
    const v = shown();
    if (v?.kind !== 'design' || !v.rev) return;
    const n = ++asked;
    try {
      const b = await get<DesignBillView>(`${DESIGN_BILL_PATH}?name=${encodeURIComponent(v.name)}&rev=${v.rev}`);
      if (n !== asked || shown() !== v) return;
      v.bom = b;
      v.bill = b.total;
      ui.text('dg-bill', b.total);
      render(v);
    } catch (e) {
      ui.env.console.debug(`panel: designs: the bill: ${why(e)}`);
    }
  }

  return {
    render,
    marked: () => (mark && bill ? (bill.rows.find((r) => r.item === mark)?.blocks ?? null) : null),
    unmark: () => {
      mark = null;
    },
    stock: (n) => {
      if (bill && n !== bill.stock && shown()?.kind === 'design') void refresh();
    },
  };
}
