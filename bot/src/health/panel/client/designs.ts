// The Designs screen (docs/panel.md "Designs", decision 0170 addendum): the saved designs and the presets as lists,
// the one picked in a 3D view (viewer.ts; three.js is loaded the first time the screen opens), its versions with what
// was asked for each, and for an owner: change it by words (`!design change`), make a version current (`!design use`),
// copy a preset to change (`!design from`) and build it (`!build design`, through the preview with its bill and site).
// The `designs` topic keeps the lists, the month's spend and a design call in flight current; without the stream the
// screen asks GET /api/designs while it shows. A new version of the design on screen opens with what changed marked.
// The "game textures" switch (per device, off by default; absent when the server has no art) asks the view with its
// texture atlas (decision 0061 addendum 2) and draws the blocks with the game's faces.
// Track DG6: the materials as a table (need, carried, at home, missing, how it is got), the missing kinds first; a tap
// on a row marks its cells in the view; for an owner each missing kind offers the stored kinds of its shape first, then
// every kind of it (`!design swap <name> <block> with <block>`), and "Use stored kinds" swaps every missing kind for a
// stored one that holds the count (`!design swap <name> stored`). The table is asked again when the topic's `stock`
// changes (the chests changed).
// Track DG7 (designrun.ts): a call in flight is a card at the top with Cancel; the change box and the Turn row (`!design
// turn <name> <deg>`, no call) send once and say on the screen how it went; the words wait while the view loads.
import { COMMAND_MAX, DESIGN_TEX_KEY, DESIGN_VIEW_PATH, DESIGNS_PATH, DESIGNS_POLL_MS, DESIGNS_TOPIC, THREE_URL, type DesignRow, type DesignsSummary, type DesignView, type PresetRow, type WireView } from '../shared.ts';
import { createBom } from './bom.ts';
import { createRun } from './designrun.ts';
import { applyDelta, type DeltaOp, type Json } from './delta.ts';
import { dur, nice, why, type El } from './dom.ts';
import type { Page } from './page.ts';
import { factsLine, layersOf, markKinds, unpackView } from './scene.ts';
import { createView3D, type ThreeLike, type View3D } from './viewer.ts';
import type { Views } from './views.ts';

/** What is open in the view: a design's version, or a preset. */
interface Open {
  kind: 'design' | 'preset';
  name: string;
  rev: number | null;
}

/** How long a view waits for its atlas before it shows in colours. */
const ATLAS_WAIT_MS = 8000;

const usd = (n: number): string => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
const ago = (iso: string | null): string => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? `${dur(Math.max(0, Date.now() - t) / 1000)} ago` : '';
};

/** `40 oak_planks, 12 glass` (the most-used items). */
const topText = (top: [string, number][], kinds: number): string => `${top.map(([i, n]) => `${n} ${nice(i)}`).join(', ')}${kinds > top.length ? `, +${kinds - top.length} kinds` : ''}`;

export function setupDesigns(page: Page, views: Views): void {
  const { ui } = page;
  const env = ui.env;
  const el = (id: string): El => ui.need(id);
  const list = el('dg-list');
  const presets = el('dg-presets');
  const box = el('dg-view');
  const canvas = el('dg-canvas');
  const msg = el('dg-msg');
  const cut = el('dg-cut');
  const sw = { site: el('dg-site'), ground: el('dg-ground'), changes: el('dg-diff') };
  const words = el('dg-words');
  const cwords = el('dg-cwords');
  const at = el('dg-at');
  const texSw = el('dg-tex');
  /** The device's "game textures" switch: on only when the server has the art and this device turned it on. */
  const texOn = (): boolean => !!page.last.icons && ui.store.get(DESIGN_TEX_KEY) === '1';
  /** The atlas image of a view, loaded (null: it did not load in time; the view stays in colours). */
  const loadAtlas = (url: string): Promise<unknown> =>
    new Promise((done) => {
      const img = ui.el('img');
      const t = env.setTimeout(() => done(null), ATLAS_WAIT_MS);
      img.addEventListener('load', () => {
        env.clearTimeout(t);
        done(img);
      });
      img.addEventListener('error', () => {
        env.clearTimeout(t);
        done(null);
      });
      img.setAttribute('src', url);
    });
  let sum: DesignsSummary | null = null;
  let joined = false;
  let pollT: unknown = 0;
  let tickT: unknown = 0;
  let got = 0;
  let open: Open | null = null;
  let shown: DesignView | null = null;
  let v3: View3D | null = null;
  let three: Promise<ThreeLike> | null = null;
  let asked = 0;
  /** The last call as the first summary had it (null: no summary yet), so only a call that ends while the page shows opens. */
  let seenLast: string | null = null;
  /** Track DG7: the design on screen is the one opened last (false while its view loads: the change box waits). */
  let ready = false;
  const run = createRun(page);
  const note = (t: string, bad?: boolean): void => run.note(t, bad);

  const get = async <T>(url: string): Promise<T> => {
    const r = await env.fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status}`);
    return (await r.json()) as T;
  };
  // Track DG6: the materials table (bom.ts); a tapped row marks its kinds in the view
  const bom = createBom(page, get, () => shown, () => v3?.set(opts()));
  const opts = () => {
    const blocks = bom.marked();
    return { site: sw.site.checked, ground: sw.ground.checked, changes: sw.changes.checked, cut: Number(cut.value) || 1, ...(blocks && shown ? { mark: markKinds(shown, blocks) } : {}) };
  };

  // ---- three.js, the first time the screen opens (boot.ts's `vendor`: the page's one dynamic import)
  const loadThree = (): Promise<ThreeLike> => {
    three ??= env.vendor ? (env.vendor(THREE_URL) as Promise<ThreeLike>) : Promise.reject(new Error('no module loader'));
    return three;
  };
  const viewer = async (): Promise<View3D | null> => {
    if (v3) return v3;
    try {
      const T = await loadThree();
      v3 ??= createView3D(T, canvas, (fn) => (env.requestAnimationFrame ? env.requestAnimationFrame(fn) : env.setTimeout(fn, 16)), env.window.devicePixelRatio ?? 1);
      env.window.addEventListener('resize', () => v3?.resize());
      return v3;
    } catch (e) {
      env.console.debug(`panel: designs: three.js: ${why(e)}`);
      msg.textContent = 'The 3D view could not load here: reload the page, or open the panel in another browser.';
      msg.hidden = false;
      return null;
    }
  };

  // ---- the view of one design's version or a preset
  const say = (t: string): void => {
    msg.textContent = t;
    msg.hidden = !t;
  };
  async function openView(o: Open, keep = false): Promise<void> {
    const n = ++asked;
    if (!keep || o.name !== open?.name) bom.unmark();
    if (o.name !== open?.name) note('');
    ready = false;
    open = o;
    box.hidden = false;
    say('loading ...');
    const q = `${o.kind === 'preset' ? `preset=${encodeURIComponent(o.name)}` : `name=${encodeURIComponent(o.name)}${o.rev ? `&rev=${o.rev}` : ''}`}${texOn() ? '&tex=1' : ''}`;
    let v: DesignView;
    try {
      v = unpackView(await get<WireView>(`${DESIGN_VIEW_PATH}?${q}`));
    } catch (e) {
      if (n === asked) say(`Not shown: ${why(e)}`);
      return;
    }
    if (n !== asked) return;
    const same = keep && shown?.name === v.name && shown.kind === v.kind;
    shown = v;
    open = { kind: v.kind, name: v.name, rev: v.rev };
    ready = true;
    renderView(v);
    const view = await viewer();
    if (!view || n !== asked) return;
    const img = v.tex && texOn() ? await loadAtlas(v.tex.atlas) : null;
    if (n !== asked) return;
    say(v.blocks.length || v.site.length ? '' : 'This design places no block.');
    view.texture(img);
    view.show(v, opts(), same);
  }

  function renderView(v: DesignView): void {
    const top = layersOf(v);
    cut.setAttribute('max', String(top));
    cut.value = String(top);
    ui.text('dg-cutv', `all ${top} layers`);
    ui.text('dg-name', nice(v.name));
    ui.text('dg-rev', v.kind === 'preset' ? 'preset' : `v${v.rev ?? 1}${v.versions.find((x) => x.rev === v.rev)?.current ? ' (current)' : ''}`);
    ui.text('dg-about', v.ask && v.kind === 'design' ? `${v.about}. Asked: "${v.ask}"` : v.about);
    ui.text('dg-facts', `${v.dims.join(' x ')} (x y z); ${factsLine(v)}; ${v.where}${v.usd ? `; this version cost ${usd(v.usd)}` : ''}${v.created ? `, made ${ago(v.created)}` : ''}`);
    ui.text('dg-bill', v.bill);
    bom.render(v);
    ui.text('dg-diffline', v.diff ? `From v${v.diff.from}: ${v.diff.text} (green added, red removed, amber changed)` : '');
    el('dg-diffline').hidden = !v.diff;
    el('dg-groundsw').hidden = !v.terrain;
    el('dg-diffsw').hidden = !v.diff;
    el('dg-texsw').hidden = !page.last.icons;
    texSw.checked = texOn();
    el('dg-change').hidden = v.kind !== 'design';
    el('dg-turnrow').hidden = v.kind !== 'design';
    // Track DG7: the words fit the panel's command (COMMAND_MAX with `!design change <name> `)
    words.maxLength = Math.max(1, COMMAND_MAX - `!design change ${v.name} `.length);
    el('dg-buildrow').hidden = v.kind !== 'design';
    el('dg-copy').hidden = v.kind !== 'preset';
    if (v.kind === 'preset' && sum?.presets.find((p) => p.name === v.name)?.ground === 'span') el('dg-busing').value = v.name; // a span preset opened: the bridge form copies it
    const cur = v.versions.find((x) => x.current);
    el('dg-build').disabled = !!cur && cur.rev !== v.rev;
    ui.text('dg-buildnote', cur && cur.rev !== v.rev ? `The build is of the current version (v${cur.rev}): make this one current first.` : '');
    const vs = el('dg-versions');
    ui.clear(vs);
    for (const x of [...v.versions].reverse()) {
      const row = ui.el('div', `dg-ver${x.rev === v.rev ? ' on' : ''}`);
      const b = ui.el('button', 'linkish', `v${x.rev}${x.current ? ' current' : ''}`);
      b.addEventListener('click', () => void openView({ kind: 'design', name: v.name, rev: x.rev }, true));
      row.appendChild(b);
      row.appendChild(ui.el('span', 'grow', `"${x.ask}" ${x.blocks} blocks, ${usd(x.usd)}, ${ago(x.created)}`));
      if (!x.current) {
        const u = ui.el('button', 'btn small', 'Make current');
        u.dataset.need = 'owner';
        u.addEventListener('click', () => void page.send(`!design use ${v.name} v${x.rev}`, true));
        row.appendChild(u);
      }
      vs.appendChild(row);
    }
    vs.hidden = v.versions.length < 2;
  }

  cut.addEventListener('input', () => {
    const top = Number(cut.getAttribute('max')) || 1;
    const n = Number(cut.value) || 1;
    ui.text('dg-cutv', n >= top ? `all ${top} layers` : `layers 1 to ${n} of ${top}`);
    v3?.set(opts());
  });
  for (const s of Object.values(sw)) s.addEventListener('change', () => v3?.set(opts()));
  texSw.addEventListener('change', () => {
    ui.store.set(DESIGN_TEX_KEY, texSw.checked ? '1' : null);
    if (open) void openView(open, true); // asked again with (or without) the atlas
  });
  el('dg-close').addEventListener('click', () => {
    box.hidden = true;
    open = null;
    shown = null;
    asked++;
  });

  // ---- an owner's actions: chat commands, as the game's chat would send them
  el('dg-change').addEventListener('submit', (e) => {
    e?.preventDefault?.();
    const w = words.value.trim();
    if (!w || shown?.kind !== 'design') return;
    if (!ready || open?.name !== shown.name) return note('Wait: the design is still loading.', true);
    void run.act(`!design change ${shown.name} ${w}`, words);
  });
  for (const deg of [90, 180, 270]) {
    el(`dg-turn${deg}`).addEventListener('click', () => {
      if (shown?.kind !== 'design' || !ready) return;
      void run.act(`!design turn ${shown.name} ${deg}`, null);
    });
  }
  el('dg-copy').addEventListener('submit', (e) => {
    e?.preventDefault?.();
    if (shown?.kind !== 'preset') return;
    const place = at.value.trim();
    const w = cwords.value.trim();
    void page.send(`!design from ${shown.name}${place ? ` at ${place}` : ''}${w ? ` ${w}` : ''}`, true);
  });
  el('dg-bridge').addEventListener('submit', (e) => {
    e?.preventDefault?.();
    const a = el('dg-bfrom').value.trim();
    const b = el('dg-bto').value.trim();
    if (!a || !b) return;
    const using = el('dg-busing').value.trim();
    const w = el('dg-bwords').value.trim();
    void page.send(`!design bridge ${a} to ${b}${using ? ` using ${using}` : ''}${w ? ` ${w}` : ''}`, true);
  });
  el('dg-build').addEventListener('click', () => {
    const v = shown;
    if (v?.kind !== 'design') return;
    page.preview({
      title: `Build ${nice(v.name)} v${v.rev ?? 1}`,
      cmd: `!build design ${v.name}`,
      checks: [
        ['info', `${factsLine(v)}: it digs first, then the site work, then the structure.`],
        ['info', `Where: ${v.where}.`],
        ['info', `What it takes: ${v.bill}${v.bom?.rows.some((r) => r.missing > 0) ? ' (the build gets the missing kinds itself where it can)' : ''}.`],
      ],
    });
  });

  // ---- the lists
  function render(s: DesignsSummary): void {
    const on = s.on;
    ui.text('dg-month', on && s.month ? `this month ${usd(s.month.usd)} of ${usd(s.month.budget)} in ${s.month.calls} call${s.month.calls === 1 ? '' : 's'}` : '');
    ui.clear(list);
    if (!s.designs.length) list.appendChild(ui.el('p', 'muted small', on ? 'No designs yet. Ask for one in the game: !design a small oak house (stand where it goes).' : 'Designs are made by the bot when it runs with its config folder.'));
    for (const d of s.designs) list.appendChild(designItem(d));
    ui.clear(presets);
    for (const p of s.presets) presets.appendChild(presetItem(p));
    tick();
    const l = s.last;
    const key = l ? `${l.name ?? ''}:${l.rev ?? ''}:${l.line}` : '';
    // a call that ended since: a new version of the design on screen opens with what changed marked, a new design opens
    const ended = seenLast !== null && key !== seenLast && l?.ok && l.name ? l : null;
    seenLast = key;
    if (ended?.name && open?.kind === 'design' && open.name === ended.name) void openView({ kind: 'design', name: ended.name, rev: ended.rev }, true);
    else if (ended?.name && ended.kind !== 'change') void openView({ kind: 'design', name: ended.name, rev: ended.rev });
    else if (shown?.kind === 'design') {
      // another version made current (here or in the game): the versions and the build row follow
      const row = s.designs.find((d) => d.name === shown?.name);
      const cur = shown.versions.find((x) => x.current)?.rev ?? shown.rev;
      if (row && row.rev !== cur) void openView({ kind: 'design', name: shown.name, rev: shown.rev }, true);
    }
    ui.text('dg-last', l && l.secs < 1800 ? `${l.ok ? 'Last' : 'Last, not saved'} (${dur(l.secs)} ago): ${l.line}` : '');
    el('dg-last').hidden = !(l && l.secs < 1800);
    if (open?.kind === 'design' && !s.designs.some((d) => d.name === open?.name)) el('dg-close').click?.();
  }
  const item = (title: string, sub: string, cls: string, go: () => void): El => {
    const b = ui.el('button', `dg-item ${cls}`);
    b.appendChild(ui.el('b', undefined, title));
    b.appendChild(ui.el('span', 'muted small', sub));
    b.addEventListener('click', go);
    return b;
  };
  /** Track PH1: a file that cannot be opened: its name and why, no view to open. */
  const brokenItem = (d: DesignRow): El => {
    const b = ui.el('div', 'dg-item off');
    b.appendChild(ui.el('b', undefined, nice(d.name)));
    b.appendChild(ui.el('span', 'muted small', `Cannot open: ${d.broken ?? 'the file does not read'}.`));
    return b;
  };
  const designItem = (d: DesignRow): El =>
    d.broken !== undefined
      ? brokenItem(d)
      : item(
      `${nice(d.name)}${d.revs > 1 ? ` v${d.rev}` : ''}`,
      `${d.about}. ${d.size.join('x')}, ${d.blocks + d.site} blocks${d.digs ? `, ${d.digs} dug` : ''}; ${topText(d.top, d.kinds)}; ${usd(d.usd)}${d.revs > 1 ? ` in ${d.revs} versions` : ''}, ${ago(d.created)}`,
      open?.kind === 'design' && open.name === d.name ? 'on' : '',
      () => void openView({ kind: 'design', name: d.name, rev: null }),
    );
  const presetItem = (p: PresetRow): El =>
    item(nice(p.name), `${p.about}. ${p.size.join('x')}, ${p.items} items${p.ground === 'buried' ? ', dug in' : ''}${p.repeats ? ', repeats' : ''}`, open?.kind === 'preset' && open.name === p.name ? 'on' : '', () => void openView({ kind: 'preset', name: p.name, rev: null }));

  /** The call in flight: Track DG7's card (designrun.ts), counted here every second while the screen shows. */
  function tick(): void {
    env.clearTimeout(tickT);
    tickT = 0;
    run.card(sum?.busy ?? null, got);
    if (sum?.busy && views.shows('designs')) tickT = env.setTimeout(tick, 1000);
  }

  const take = (s: DesignsSummary): void => {
    sum = s;
    got = Date.now();
    if (views.shows('designs')) bom.stock(s.stock); // Track DG6: the chests changed: the table asked again
    if (views.shows('designs')) render(s);
  };
  // Track PH1: the lists are asked by GET while the stream does not stream, and also while it streams but has not
  // brought them one poll after the screen showed (a stream that never sends the topic leaves no empty screen)
  let waited = false;
  const poll = (): void => {
    env.clearTimeout(pollT);
    pollT = 0;
    if (!views.shows('designs')) return;
    if (!page.streaming() || (!sum && waited))
      void get<DesignsSummary>(DESIGNS_PATH).then(take, (e: unknown) => env.console.debug(`panel: designs: ${why(e)}`));
    waited = true;
    pollT = env.setTimeout(poll, DESIGNS_POLL_MS);
  };
  views.on(() => {
    if (!views.shows('designs')) return;
    if (!joined) {
      joined = true;
      page.listen(DESIGNS_TOPIC, (data) => {
        const m = JSON.parse(data) as { snap?: DesignsSummary; d?: DeltaOp[] };
        if (m.snap) take(m.snap);
        else if (m.d && sum) take(applyDelta(sum as unknown as Json, m.d) as unknown as DesignsSummary);
      });
      void loadThree().catch(() => undefined); // fetched while the list comes
    }
    if (sum) render(sum);
    if (!pollT) poll();
    v3?.resize();
  });
}
