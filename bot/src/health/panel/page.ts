// GET / (docs/panel.md, decision 0156): the control panel page, laid out by the owner's questions. Server-rendered:
// the structure (the Now strip, the alert slot, the map as the stage with the command bar under it, the dock with
// Activity, Items, Settings and Advanced, the phone's tab bar, the preview card), the inventory grid's 41 cells, the
// settings rows, plus the current state as JSON; the page's browser modules (client/, decision 0061: type-stripped
// TypeScript served by assets.ts, the entry named in one <script type="module">) fill the nodes from that JSON at once
// and then from the push channel (/api/stream) or the poll. No build step, no external assets: the bot's machine may
// be offline from the internet (glyphs are inline SVG, fonts are the system's; the item pictures are the panel's own
// /icons/<name>.png, decision 0046, and a cell keeps its glyph without one).
import { clientModules, ENTRY_MODULE } from './assets.ts'; // decision 0061
import { DOCKS, PHONE_MAX_PX, THEME_KEY, VIEW_KEY } from './shared.ts';
import { MAP_LAYERS, MAP_OVERLAYS } from './client/mapdefs.ts'; // decision 0062: the map screen's switches
import { glyphDefs } from './glyphs.ts';
import { liteState, type PanelSetting, type PanelState } from './state.ts';
import { FIRST_SETTINGS, settingGroups } from '../../chat/help.ts'; // the settings groups; the 15 on the Settings tab
import { MODE_KEYS, MODE_NAMES, modeValues } from '../../chat/modes.ts'; // the mode selector
import { formatSettingValue } from '../../config/settings.ts';

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON for a <script type="application/json"> block (no `</script>` breakout). */
const scriptJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c');

/** Decision 0156: the parts the page always has (tests look for them). */
export const STATUS_BLOCKS = ['now', 'alert', 'stage', 'cmdbar', 'dock', 'p-activity', 'p-items', 'p-designs', 'p-settings', 'p-advanced', 'tabbar', 'pv'] as const;

/** The command bar's chips: the label of each fixed command (state.ts QUICK_COMMANDS). */
const CHIP_LABELS: Record<string, string> = { '!come': 'Come to me', '!home go': 'Go home', '!unload': 'Unload', '!eat': 'Eat', '!guard on': 'Guard on', '!status': 'Status' };
const DOCK_LABELS: Record<string, string> = { activity: 'Activity', items: 'Items', designs: 'Designs', settings: 'Settings', advanced: 'Advanced' };

/** One inventory cell; the script sets the glyph, colour, letters, count and durability, and the picture when the server has one (decision 0046). */
function cell(slot: string, hint: string, extra = ''): string {
  return `<button type="button" class="cell empty${extra}" data-slot="${slot}" title="${hint}"><svg viewBox="0 0 16 16" aria-hidden="true"><use href="#g-item"></use></svg><img class="ic" alt="" hidden><b class="ab"></b><i class="ct"></i><span class="dur" hidden><span></span></span></button>`;
}

function inventoryHtml(): string {
  const equip = ['head', 'chest', 'legs', 'feet'].map((n, i) => cell(`a${i}`, n, ' eq')).join('') + cell('off', 'offhand', ' eq');
  let main = '';
  for (let i = 9; i < 36; i++) main += cell(`s${i}`, `inventory ${i}`);
  let hot = '';
  for (let i = 0; i < 9; i++) hot += cell(`s${i}`, `hotbar ${i + 1}`);
  return `<div class="inv" id="inventory"><div class="equip" aria-label="armour and offhand">${equip}</div><div class="slots"><div class="grid9" aria-label="inventory">${main}</div><div class="grid9 hotbar" aria-label="hotbar">${hot}</div></div></div>`;
}

/** `opt`: a row shown only while it has a value (the script unhides `<id>-k` and `<id>`). */
const kv = (title: string, rows: [string, string, 'opt'?][], more = ''): string => `<dl class="kv"><h3>${title}</h3>${rows.map(([id, k, opt]) => (opt ? `<dt id="${id}-k" hidden>${k}</dt><dd id="${id}" hidden>-</dd>` : `<dt>${k}</dt><dd id="${id}">-</dd>`)).join('')}${more}</dl>`;

/** One vital of the Now strip: a glyph, the number and a thin bar. */
const vital = (id: string, icon: string, label: string): string => `<span class="vital" title="${label}"><svg aria-hidden="true"><use href="#u-${icon}"></use></svg><span class="num" id="v-${id}">-</span><i><b id="b-${id}"></b></i></span>`;

/** The strip's and the tab bar's glyphs (16 x 16, currentColor; no game art). */
const UI_ICONS: Record<string, string> = {
  heart: '<path fill="currentColor" d="M3 3h3v1h1v1h2V4h1V3h3v1h1v4h-1v1h-1v1h-1v1h-1v1H9v1H7v-1H6v-1H5v-1H4V9H3V8H2V4h1z"/>',
  food: '<rect fill="currentColor" x="2" y="5" width="12" height="7" rx="3.2"/>',
  shield: '<path fill="currentColor" d="M3 2h10v6c0 3-2 5-5 6-3-1-5-3-5-6z"/>',
  slots: '<path fill="currentColor" d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z"/>',
  now: '<path fill="none" stroke="currentColor" stroke-width="1.6" d="M1 9h3l2-5 3 9 2-4h4"/>',
  map: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 4l4-1.5 4 1.5 4-1.5v9.5l-4 1.5-4-1.5-4 1.5zM6 2.5V12M10 4v9.5"/>',
  cmd: '<path fill="none" stroke="currentColor" stroke-width="1.8" d="M3 4l4 4-4 4M8.5 12H13"/>',
  items: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 4h12v9H2zM2 7.5h12M7 7.5v2h2v-2"/>',
  designs: '<path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 7.5l6-5 6 5M3.5 6.5V14h9V6.5M6.5 14v-4h3v4"/>',
  more: '<path fill="none" stroke="currentColor" stroke-width="1.5" d="M2 4h12M2 8h12M2 12h12"/>',
};
const uiIcons = (): string => `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${Object.entries(UI_ICONS).map(([k, v]) => `<symbol id="u-${k}" viewBox="0 0 16 16">${v}</symbol>`).join('')}</defs></svg>`;
const icon = (k: string): string => `<svg aria-hidden="true"><use href="#u-${k}"></use></svg>`;

/** a text setting whose values are a few words (`reach|near|all`) gets a select. */
export const enumValues = (values: string | undefined): string[] | undefined => (values && /^[a-z]+(\|[a-z]+)+$/.test(values) && !values.includes('version') ? values.split('|') : undefined);

/** One settings row: switch / number with bounds / text or choice, the default, Reset, the source. */
function settingRow(r: PanelSetting, group: string): string {
  const k = esc(r.key);
  const choices = r.kind === 'text' ? enumValues(r.values) : undefined;
  const input =
    r.kind === 'boolean'
      ? `<label class="sw"><input type="checkbox" data-key="${k}"${r.value === 'on' ? ' checked' : ''} aria-label="${k}"><span></span></label>`
      : choices
        ? `<select data-key="${k}">${choices.map((c) => `<option${c === r.value ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>`
        : r.kind === 'text'
          ? `<input data-key="${k}" type="text" value="${esc(r.value)}" placeholder="${esc(r.values ?? '')}"> <button class="setbtn" data-key="${k}">set</button>`
          : `<input data-key="${k}" type="number" inputmode="decimal" value="${esc(r.value)}" min="${r.min ?? ''}" max="${r.max ?? ''}" step="any"> <button class="setbtn" data-key="${k}">set</button>`;
  const range = r.kind === 'boolean' ? '' : r.kind === 'text' ? (choices ? '' : (r.values ?? 'text')) : `${r.min}..${r.max}${r.unit ? ` ${r.unit}` : ''}`;
  const changed = r.value !== r.default;
  return `<tr data-row="${k}" data-def="${esc(r.default)}" data-kind="${r.kind}" data-group="${esc(group)}"${changed ? ' class="changed"' : ''}><td><b>${k}</b> <span class="badge" data-src="${k}">${esc(r.source)}</span><div class="muted small">${esc(r.description)}</div></td><td class="setctl">${input}</td><td class="muted small">${range ? `${esc(range)}<br>` : ''}default ${esc(r.default)} <button class="reset small" data-reset="${k}" data-need="owner"${changed ? '' : ' hidden'}>reset</button></td></tr>`;
}

/** The settings by `!help settings` group: `only` the Settings tab's (FIRST_SETTINGS), else every other one (Advanced, All settings). */
function settingsHtml(s: PanelState, front: boolean): string {
  const byKey = new Map(s.settings.map((r) => [r.key, r]));
  const firsts = new Set<string>(FIRST_SETTINGS);
  return settingGroups(front ? FIRST_SETTINGS : undefined)
    .map(([g, keys]) => {
      const rows = keys.filter((k) => front || !firsts.has(k)).map((k) => byKey.get(k)).filter((r): r is PanelSetting => r !== undefined);
      return rows.length ? `<tr class="grp" data-grp="${esc(g)}"><td colspan="3">${esc(g)}</td></tr>${rows.map((r) => settingRow(r, g)).join('')}` : '';
    })
    .join('');
}

/** The modes as the page compares them: [{name, values: {key: "12"}}]. */
export function modesData(): { name: string; values: Record<string, string> }[] {
  return MODE_NAMES.map((m) => {
    const v = modeValues(m);
    return { name: m, values: Object.fromEntries(MODE_KEYS.map((k) => [k, formatSettingValue(k, v[k])])) };
  });
}

const btn = (id: string, label: string, aria: string, cls = '', need = ''): string => `<button type="button" id="${id}"${cls ? ` class="${cls}"` : ''}${need ? ` data-need="${need}"` : ''} aria-label="${aria}" title="${aria}">${label}</button>`;

/**
 * Decision 0062: the map (client/mapview.ts; docs/map.md), the stage of decision 0156: the canvas, the tools (Point,
 * Area), the zoom / follow / layers controls, the layers and overlays panel (switches from mapdefs.ts, so a new overlay
 * needs no markup), the Y-slice bar and the sheet of what was picked with its actions (each opens the preview).
 */
function mapScreenHtml(): string {
  const layers = MAP_LAYERS.map((l) => `<label><input type="radio" name="map-layer" data-layer="${l.id}"${l.id === 'surface' ? ' checked' : ''}> ${esc(l.label)}</label>`).join('');
  const ovs = MAP_OVERLAYS.map((o) => `<label><input type="checkbox" data-ov="${o.id}"${o.on ? ' checked' : ''}><i style="background:${o.colour}"></i>${esc(o.label)}</label>`).join('');
  return `<div id="mapscreen" class="mapscreen">
  <canvas id="mapcv" aria-label="map of the world around the bot"></canvas><canvas id="mapmk" aria-hidden="true"></canvas>
  <div class="tools" role="group" aria-label="map tools">${btn('map-point', 'Point', 'pick a block, a chest, a waypoint, a mob or a player', 'on')}${btn('map-box', 'Area', 'drag an area: clear, fill, floor, wall, quarry')}</div>
  <div class="mapctl" role="group" aria-label="map view">${btn('map-zin', '+', 'zoom in')}${btn('map-zout', '&minus;', 'zoom out')}${btn('map-follow', '&#9678;', 'keep the bot in view', 'on')}${btn('map-layers-btn', '&#9776;', 'layers and overlays')}</div>
  <div id="map-layers" class="maplayers" hidden>
    <h3>Layer</h3><div class="opts">${layers}</div>
    <h3>Show</h3><div class="opts">${ovs}</div>
    <div class="opts"><label><input type="checkbox" id="map-tex" checked> textures when zoomed in</label></div>
  </div>
  <div id="map-slice" class="mapslice" hidden>${btn('map-ydown', '&minus;', 'one block lower')}<input type="range" id="map-y" min="-64" max="319" value="64" aria-label="slice height">${btn('map-yup', '+', 'one block higher')}<b id="map-yv">y 64</b></div>
  <div id="map-status" class="mapstatus"></div>
  <div id="map-sheet" class="sheet" role="dialog" aria-label="what was picked" hidden>
    <div class="sheethead"><b id="sheet-title"></b>${btn('sheet-close', '&times;', 'close', 'xbtn')}</div>
    <div id="sheet-body" class="small"></div>
    <div id="sheet-box" class="small sheetbox" hidden><label>y <input id="box-y1" type="number" inputmode="numeric"></label><label>to <input id="box-y2" type="number" inputmode="numeric"></label><select id="box-block" aria-label="block to place"></select><span id="box-size" class="muted"></span></div>
    <div id="sheet-acts" class="acts"></div>
  </div>
</div>`;
}

/** Decision 0156: the one preview every action goes through (client/preview.ts): what, the exact command, the checks, then Run now or Add to queue. */
function previewHtml(): string {
  return `<aside id="pv" class="card" role="dialog" aria-label="preview" hidden>
  <header><h3><span id="pv-title"></span><span class="sub">Preview. Nothing has been sent.</span></h3>${btn('pv-close', '&times;', 'close', 'xbtn')}</header>
  <input id="pv-name" type="text" maxlength="32" autocapitalize="off" spellcheck="false" aria-label="name" hidden>
  <div id="pv-cmd" class="cmdline"></div>
  <ul id="pv-checks" class="checks"></ul>
  <div class="row">${btn('pv-run', 'Run now', 'run it now', 'btn primary')}${btn('pv-queue', 'Add to queue', 'add it to the job queue (!queue add)', 'btn')}${btn('pv-cancel', 'Cancel', 'do not send', 'btn quiet')}</div>
</aside>`;
}

/** Decision 0065: the Bring picker (client/bring.ts), from an Items row or the map's chest; its command goes to the preview. */
function bringSheetHtml(): string {
  return `<div id="bring" class="card bringsheet" role="dialog" aria-label="bring items" hidden>
  <header><h3 id="bring-title">Bring</h3>${btn('bring-close', '&times;', 'close', 'xbtn')}</header>
  <select id="bring-item" aria-label="item" hidden></select>
  <div id="bring-picks" class="acts"></div>
  <label class="small">how many <input id="bring-n" type="number" inputmode="numeric" min="1" max="2304"></label>
  <div class="small"><label><input type="radio" name="bring-to" id="bring-me" checked> <span id="bring-me-l">to me</span></label> <label><input type="radio" name="bring-to" id="bring-home"> home</label></div>
  <div id="bring-note" class="small muted"></div>
  <div id="bring-cmd" class="cmdline"></div>
  <div class="row">${btn('bring-go', 'Preview', 'show the command and its checks', 'btn primary', 'member')}</div>
</div>`;
}

/** Activity (client/jobs.ts, client/away.ts): the window, the summary, the detail level; now, the questions, next, earlier, the notes, the chat. */
function activityHtml(): string {
  const lv = ['Quiet', 'Normal', 'Verbose', 'Debug'].map((l, i) => `<button type="button" data-lvl="${i}" id="lvl-${i}">${l}</button>`).join('');
  const f = [['all', 'All'], ['bad', 'Needs a look'], ['job', 'Jobs'], ['auto', 'By itself']].map(([k, l]) => `<button type="button" class="chip" data-f="${k}" id="af-${k}">${l}</button>`).join('');
  return `<section class="panel" id="p-activity" aria-label="activity">
  <div class="p-head"><h2>Activity</h2><select id="aw-since" class="in" aria-label="the window"><option value="look">since I last looked</option><option value="1">last hour</option><option value="8">last 8 hours</option><option value="24">last 24 hours</option><option value="168">last 7 days</option></select></div>
  <p id="aw-sum" class="sum">-</p>
  <div class="row"><span class="k">Detail</span><span class="seg" id="lvl">${lv}</span></div>
  <div class="grp" id="g-now"><h3>Now</h3><div id="jb-run"></div><div id="aw-now"></div></div>
  <div class="grp" id="g-ask" hidden><h3>Questions</h3><div id="aw-asks"></div></div>
  <div class="grp" id="g-next"><h3>Next <span id="jb-state" class="muted"></span><span class="sp"></span><label data-need="member">if a job fails <select id="jb-onfail" class="in" aria-label="after a failed job"><option value="next">go on</option><option value="stop">pause</option></select></label>${btn('jb-pause', 'Pause queue', 'pause the queue (!queue pause)', 'btn small', 'member')}${btn('jb-resume', 'Resume queue', 'go on (!queue resume)', 'btn small', 'member')}${btn('jb-clear', 'Clear', 'remove the waiting jobs (!queue clear)', 'btn small quiet', 'member')}</h3><div id="jb-wait"></div></div>
  <div class="grp" id="g-earlier"><h3>Earlier<span class="sp"></span>${btn('aw-seen', 'Mark seen', 'mark everything as seen', 'btn small quiet')}</h3><div class="filters" id="af">${f}</div><div id="aw-tl"></div></div>
  <div class="grp" id="g-notes"><h3>Notes</h3><div id="aw-notes"></div></div>
  <details class="grp" id="g-chat"><summary>Bot chat and replies</summary><pre id="chat" class="log"></pre></details>
</section>`;
}

/** Items (client/inventory.ts, client/storage.ts): one search over carried and stored, then Carried, Stored or Changes. */
function itemsHtml(): string {
  const seg = [['carried', 'Carried'], ['stored', 'Stored'], ['changes', 'Changes']].map(([k, l]) => `<button type="button" data-iv="${k}" id="iv-${k}-b">${l}</button>`).join('');
  return `<section class="panel" id="p-items" aria-label="items">
  <div class="p-head"><h2>Items</h2><span id="inv-sum" class="muted small"></span></div>
  <input id="st-q" type="search" placeholder="search carried and stored: diamonds, iron, logs, food" aria-label="search the items" maxlength="64" autocapitalize="off" spellcheck="false" autocomplete="off">
  <div id="st-results" class="stres" aria-live="polite"></div>
  <span class="seg" id="iseg">${seg}</span>
  <div id="iv-carried" class="ivs">${inventoryHtml()}<div id="iteminfo" class="iteminfo muted small">tap or right-click a slot: what it is and what to do with it</div></div>
  <div id="iv-stored" class="ivs" hidden><div id="st-fresh" class="note">-</div><div id="st-vault" class="note" hidden></div>${btn('st-scan', 'Read them now', 'walk to the unread containers and look inside (!chests scan)', 'btn small', 'member')}<div id="st-cats" class="stcats"></div></div>
  <div id="iv-changes" class="ivs" hidden><div id="st-recent"></div></div>
</section>`;
}

/**
 * decision 0170 addendum: Designs (client/designs.ts, viewer.ts): the saved designs and the presets, the one picked in a
 * 3D view with its versions; an owner changes it by words, makes a version current, copies a preset and builds.
 */
function designsHtml(): string {
  const sw = (id: string, label: string, wrap = ''): string => `<label${wrap ? ` id="${wrap}"` : ''}><input type="checkbox" id="${id}" checked> ${label}</label>`;
  return `<section class="panel" id="p-designs" aria-label="designs">
  <div class="p-head"><h2>Designs</h2><span id="dg-month" class="muted small"></span></div>
  <div id="dg-busy" class="dg-card" role="status" hidden><div class="row"><b id="dg-rtitle" class="grow"></b>${btn('dg-rcancel', 'Cancel', 'cut the call (!design cancel): what it spent is still paid', 'btn small')}</div><div id="dg-rwords" class="small"></div><div id="dg-rfacts" class="muted small"></div></div>
  <div id="dg-last" class="note small" hidden></div>
  <div id="dg-view" class="dg-view" hidden>
    <div class="row"><b id="dg-name"></b><span id="dg-rev" class="muted small"></span><span class="sp"></span>${btn('dg-close', 'Close', 'close the 3D view', 'btn small quiet')}</div>
    <div class="dg-stage"><canvas id="dg-canvas" aria-label="the design in 3D: drag to turn, pinch or wheel to zoom, two fingers or right drag to move"></canvas><div id="dg-msg" class="dg-msg" hidden></div></div>
    <div class="row small dg-tools"><label class="dg-cut">layers <input type="range" id="dg-cut" min="1" max="1" value="1" step="1" aria-label="layers shown, from the bottom"></label><span id="dg-cutv" class="muted"></span>${sw('dg-site', 'site work')}${sw('dg-ground', 'ground', 'dg-groundsw')}${sw('dg-diff', 'changes', 'dg-diffsw')}<label id="dg-texsw" hidden><input type="checkbox" id="dg-tex"> game textures</label></div>
    <p id="dg-diffline" class="small dg-diff" hidden></p>
    <p id="dg-about" class="small"></p>
    <p id="dg-facts" class="small muted"></p>
    <div class="dg-bom"><div class="row small"><b>Materials</b><span id="dg-bill" class="muted grow"></span><button type="button" id="dg-swapall" class="btn small" data-need="owner" hidden>Use stored kinds</button></div><div id="dg-bomt" class="dg-bomt" role="table" aria-label="the materials: need, carried, at home, missing, how it is got"></div></div>
    <div id="dg-versions" class="dg-versions" hidden></div>
    <form id="dg-change" class="row" data-need="owner" autocomplete="off"><input id="dg-words" class="grow" maxlength="1000" placeholder="change it: add a chimney, remove the porch" aria-label="what to change"><button type="submit" id="dg-chgo" class="btn primary">Change</button></form>
    <div id="dg-turnrow" class="row small" data-need="owner"><span class="muted">Turn it (no call, no cost):</span><button type="button" id="dg-turn90" class="btn small">90° right</button><button type="button" id="dg-turn180" class="btn small">180°</button><button type="button" id="dg-turn270" class="btn small">90° left</button></div>
    <p id="dg-chmsg" class="small dg-chmsg" role="status" hidden></p>
    <div id="dg-buildrow" class="row" data-need="owner">${btn('dg-build', 'Build...', 'build the current version (!build design)', 'btn')}<span id="dg-buildnote" class="muted small"></span></div>
    <form id="dg-copy" class="row" data-need="owner" autocomplete="off" hidden><input id="dg-cwords" class="grow" maxlength="1000" placeholder="copy it to change: two floors, a stone base" aria-label="what to change in the copy"><input id="dg-at" maxlength="40" placeholder="where: a waypoint or x y z" aria-label="where it goes (empty: where you stand in the game)"><button type="submit" class="btn primary">Copy</button></form>
  </div>
  <div class="grp"><h3>Saved</h3><div id="dg-list" class="dg-list"></div></div>
  <div class="grp"><h3>Presets</h3><div id="dg-presets" class="dg-list"></div></div>
  <div class="grp" data-need="owner"><h3>Bridge</h3><form id="dg-bridge" class="row dg-bridge" autocomplete="off"><input id="dg-bfrom" maxlength="40" placeholder="from: x y z, a waypoint or here" aria-label="the bridge's first end"><input id="dg-bto" maxlength="40" placeholder="to: x y z, a waypoint or here" aria-label="the bridge's second end"><input id="dg-busing" maxlength="40" placeholder="of: bridge_segment" aria-label="the segment it copies (a span preset or a design made from one)"><input id="dg-bwords" maxlength="300" placeholder="arches, no supports; anything more asks Claude" aria-label="the supports, or more words for one call"><button type="submit" class="btn primary">Bridge</button></form><p class="muted small">The two ends share an x or a z (or it turns once); it is drawn without a call unless the words ask for more than supports.</p></div>
</section>`;
}

/** Settings: the mode, the 15 of `!set`, the standing goals ("Keeps up by itself"), the way to the rest. */
function settingsTabHtml(s: PanelState): string {
  return `<section class="panel" id="p-settings" aria-label="settings">
  <div class="p-head"><h2>Settings</h2><span class="note ro">Only the owner changes these.</span></div>
  <div class="grp"><h3>Mode</h3><div class="modes">now <b id="mode-now">-</b> ${MODE_NAMES.map((m) => `<button type="button" class="mode btn small" data-mode="${m}" data-need="owner">${m}</button>`).join('')}</div></div>
  <div class="grp"><h3>What it does and how careful it is</h3><div class="tw"><table><tbody id="settings-front">${settingsHtml(s, true)}</tbody></table></div></div>
  <div class="grp"><h3>Keeps up by itself</h3><div id="jb-goals"></div></div>
  <div class="linkrow"><span class="note">${FIRST_SETTINGS.length} settings here (the ones <code>!set</code> shows); the other ${Math.max(0, s.settings.length - FIRST_SETTINGS.length)} are in Advanced.</span><button type="button" class="btn" data-go="advanced" data-sub="all">All settings</button></div>
</section>`;
}

/** Advanced: every other setting, the log, the processes, the counters, access, the command reference. */
function advancedHtml(s: PanelState): string {
  const subs = [['all', 'All settings'], ['log', 'Log'], ['proc', 'Processes'], ['diag', 'Diagnostics'], ['access', 'Access'], ['ref', 'Commands']].map(([k, l]) => `<button type="button" class="chip" data-sub="${k}" id="sub-${k}">${l}</button>`).join('');
  const sw = (id: string, aria: string): string => `<label class="sw"><input type="checkbox" id="${id}" aria-label="${aria}"><span></span></label>`;
  return `<section class="panel" id="p-advanced" aria-label="advanced">
  <div class="p-head"><h2>Advanced</h2></div>
  <div class="subtabs" id="subtabs">${subs}</div>
  <div class="adv" id="a-all"><div class="filters"><input id="set-q" type="search" placeholder="search the other settings" aria-label="search settings"><label><input type="checkbox" id="set-changed"> changed only</label></div><div class="tw"><table><tbody id="settings">${settingsHtml(s, false)}</tbody></table></div></div>
  <div class="adv" id="a-log"><div class="filters"><select id="log-level" class="in" aria-label="level"><option value="">all levels</option><option value="INFO">info and up</option><option value="WARN">warnings and errors</option><option value="ERROR">errors</option></select><select id="log-mod" class="in" aria-label="module"><option value="">all modules</option></select><input id="log-q" type="search" placeholder="filter" aria-label="filter the log"></div><pre id="logs" class="log"></pre></div>
  <div class="adv" id="a-proc"><p class="note">Who has the body: the highest priority that wants it wins, the rest wait. <span id="paused"></span></p><ol class="stack" id="stack"></ol><h3>The status line (!status)</h3><pre id="status" class="log">${esc(s.status.join('\n'))}</pre></div>
  <div class="adv" id="a-diag"><div class="kvs">
    ${kv('Bot', [['v-sat', 'saturation'], ['v-time', 'time'], ['v-pos', 'position'], ['v-dimension', 'dimension'], ['v-weather', 'weather'], ['v-flight', 'flight'], ['v-milk', 'milk', 'opt'], ['v-rockets', 'rockets', 'opt'], ['v-elytra', 'elytra', 'opt'], ['v-deaths', 'deaths'], ['v-lastdeath', 'last death']])}
    ${kv('Connection', [['conn', 'link'], ['server', 'server'], ['task', 'task'], ['ver', 'game'], ['k-server', 'address'], ['k-version', 'version'], ['k-state', 'state'], ['k-uptime', 'up'], ['k-reconnects', 'reconnects'], ['k-kicks', 'kicks'], ['k-last', 'last disconnect']])}
    ${kv('Fights', [['c-fights', 'fights'], ['c-kills', 'kills'], ['c-retargets', 'retargets'], ['c-flees', 'flees'], ['c-guard', 'guard triggers'], ['c-damage', 'damage taken'], ['c-lasthit', 'last hit']])}
    ${kv('World memory', [['m-chests', 'chests'], ['m-read', 'chests read'], ['m-herds', 'herds'], ['m-forests', 'forests'], ['m-ores', 'ores seen']], '<dd class="wide"><details id="chestbox"><summary class="small"><a href="/api/chests" onclick="return false">chest list</a></summary><div id="chestwrap" class="tw small"></div></details></dd>')}
    ${kv('Planner', [['p-threads', 'threads'], ['p-plans', 'plans'], ['p-forward', 'forwarding'], ['p-crashes', 'crashes']])}
    <dl class="kv"><h3>Notifications</h3><dt>the bot (notify)</dt><dd>${sw('aw-bot', 'the bot makes notifications (!set notify)')}</dd><dt>this device</dt><dd>${sw('aw-dev', 'notifications on this device')}</dd><dd class="wide small muted" id="aw-note"></dd></dl>
    <dl class="kv" data-need="owner"><h3>Discord</h3><dd class="wide" id="aw-discord"></dd></dl>
    <dl class="kv"><h3>This page</h3><dt>updates</dt><dd id="pg-mode">-</dd><dt>theme</dt><dd><button type="button" id="theme" class="btn small" aria-label="switch theme">light</button></dd><dt>debug</dt><dd><a href="/map" target="_blank" rel="noopener">the debug map</a></dd></dl>
  </div></div>
  <div class="adv" id="a-access">
    <p class="note" id="ac-me">-</p>
    <div class="tw"><table><thead><tr><th>Device</th><th>Player</th><th>Role</th><th>Last seen</th><th></th></tr></thead><tbody id="ac-devs"></tbody></table></div>
    <div class="row" data-need="member"><label for="ac-code">Sign in another device: type the code it shows</label><input id="ac-code" type="text" maxlength="9" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="123456"><select id="ac-role" class="in" aria-label="the role it gets" data-need="owner"><option value="owner">as an owner</option><option value="member">as a member</option></select><button type="button" id="ac-approve" class="btn small">Approve</button><button type="button" id="ac-confirm" class="btn small primary" hidden>Confirm</button></div>
    <pre id="ac-reply" class="small muted"></pre>
    <div data-need="owner"><h3>Discord</h3><div class="tw"><table><thead><tr><th>Discord</th><th>Plays as</th><th>Role</th><th></th></tr></thead><tbody id="ac-dc"></tbody></table></div><div class="row"><input id="ac-dwho" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="Discord id or name" aria-label="the Discord user"><select id="ac-drole" class="in" aria-label="their role"><option value="member">as a member</option><option value="owner">as an owner</option></select><button type="button" id="ac-dadd" class="btn small">Add</button></div></div>
    <div class="tw"><table><thead><tr><th>Role</th><th>May</th></tr></thead><tbody><tr><td>owner</td><td>Everything: every command, the settings, the roles and the brake.</td></tr><tr><td>member</td><td>Every command except changing the settings, the roles and the brake.</td></tr><tr><td>anyone else</td><td>No panel (the sign-in page only); in the game !help, !status, !pos and the other read-only commands.</td></tr></tbody></table></div>
    <p class="note">Scripts keep the token from the config file (Authorization: Bearer); no page asks for it.</p>
  </div>
  <div class="adv" id="a-ref"><details id="helpbox"><summary>The command reference: every command, mode and setting (!help)</summary><div id="helpwrap" class="tw"></div></details></div>
</section>`;
}

const THEME_BOOT = `(function(){var t=null;try{t=localStorage.getItem('${THEME_KEY}')}catch(e){}if(t!=='light'&&t!=='dark'){t=(window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark'}document.documentElement.dataset.theme=t})();`;
/** Decision 0156: the dock's tab before the first paint (a phone always opens on Now). */
// Track PH1: the role is never set here: the server writes the device's on <html> (renderPanelPage's role) and GET /api/me
// says it again; a script that set 'owner' showed a member's page the owner's controls until /api/me answered.
const VIEW_BOOT = `(function(){var v=null;try{v=localStorage.getItem('${VIEW_KEY}')}catch(e){}var r=document.documentElement.dataset;r.dock=${JSON.stringify(DOCKS)}.indexOf(v)>=0?v:'activity';r.tab='now';r.sub='all'})();`;

const PHONE = `@media (max-width: ${PHONE_MAX_PX}px)`;

const CSS = `
:root,[data-theme="dark"]{color-scheme:dark;--bg:#0e1315;--panel:#151c1f;--raised:#1d262a;--sunk:#0a0f11;--line:#2b383d;--soft:#1f2a2e;--ink:#e2eaeb;--ink2:#aab9bc;--ink3:#7d8e92;--accent:#3fc5d2;--on-accent:#04262a;--accent-soft:rgba(63,197,210,.15);--ok:#4fc48b;--ok-soft:rgba(79,196,139,.15);--warn:#eab54a;--warn-soft:rgba(234,181,74,.15);--on-warn:#2b1f00;--bad:#f26d66;--bad-soft:rgba(242,109,102,.15);--on-bad:#2d0705;--idle:rgba(140,155,160,.16);--slot:#0b1012;--shadow:0 8px 28px rgba(0,0,0,.5);--void:#070a0b}
[data-theme="light"]{color-scheme:light;--bg:#e8edec;--panel:#f5f7f7;--raised:#fff;--sunk:#dbe3e2;--line:#bfcbca;--soft:#d6dfde;--ink:#142023;--ink2:#405257;--ink3:#62757a;--accent:#0a7785;--on-accent:#fff;--accent-soft:rgba(10,119,133,.12);--ok:#177a4b;--ok-soft:rgba(23,122,75,.12);--warn:#8f5f00;--warn-soft:rgba(200,140,0,.18);--on-warn:#fff;--bad:#bd322b;--bad-soft:rgba(189,50,43,.11);--on-bad:#fff;--idle:rgba(70,90,95,.12);--slot:#aab6b7;--shadow:0 8px 28px rgba(20,32,35,.22);--void:#c4cecd}
*,*::before,*::after{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--ink);font:13.5px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden;-webkit-text-size-adjust:100%}
[hidden]{display:none!important}
h2,h3,p,ol,ul{margin:0;padding:0}
ul,ol{list-style:none}
pre,code,.cmdline,.log{font-family:ui-monospace,"Cascadia Mono",Menlo,Consolas,monospace}
pre{margin:0;white-space:pre-wrap;word-break:break-word;font-size:12px}
a{color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
button,input,select{font:inherit;color:inherit}
button,.btn{border:1px solid var(--line);background:var(--raised);border-radius:4px;padding:5px 11px;cursor:pointer;min-height:30px}
button:hover:not(:disabled){border-color:var(--ink3)}
button:disabled{opacity:.45;cursor:not-allowed}
.btn.primary,button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
.btn.danger,button.danger{background:var(--bad);border-color:var(--bad);color:var(--on-bad);font-weight:600}
.btn.quiet{background:none}
.small,.btn.small,button.small{font-size:12px}
.btn.small,button.small{padding:2px 8px;min-height:24px}
input[type=number],input[type=text],input[type=search],select{background:var(--sunk);border:1px solid var(--line);border-radius:4px;padding:4px 7px;min-height:30px}
.muted{color:var(--ink3)}.grow{flex:1;min-width:0}.num{font-variant-numeric:tabular-nums}
.k{color:var(--ink3);font-size:.86em;letter-spacing:.04em;text-transform:uppercase}
.note{color:var(--ink2);font-size:.93em}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:4px;overflow:hidden;background:var(--sunk);align-self:start}
.seg button{border:0;border-radius:0;background:none;padding:3px 9px;min-height:26px;color:var(--ink2)}
.seg button+button{border-left:1px solid var(--line)}
.seg button.on{background:var(--accent);color:var(--on-accent);font-weight:600}
.chip{border:1px solid var(--line);background:none;border-radius:20px;padding:2px 10px;min-height:26px;color:var(--ink2);white-space:nowrap}
.chip.on{background:var(--accent-soft);border-color:var(--accent);color:var(--ink)}
.pill,.badge{display:inline-block;font:600 11px/1 system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;padding:4px 7px;border-radius:2px;white-space:nowrap;background:var(--idle);color:var(--ink2)}
.pill.run,.pill.done,.b-done,.st-active{background:var(--ok-soft);color:var(--ok)}
.pill.wait,.pill.partial,.b-partial,.b-running,.b-waiting,.st-held,.st-paused{background:var(--warn-soft);color:var(--warn)}
.pill.stop,.pill.failed,.pill.stalled,.b-failed,.b-cancelled,.b-skipped{background:var(--bad-soft);color:var(--bad)}
.app{display:grid;height:100vh;height:100dvh;grid-template-columns:minmax(0,1fr) 400px;grid-template-rows:auto auto minmax(0,1fr) auto;grid-template-areas:"now now" "alert alert" "stage dock" "cmd dock"}
[data-dock="advanced"] .app{grid-template-columns:minmax(0,1fr) min(640px,60%)}
.now{grid-area:now;display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;gap:6px 18px;align-items:center;background:var(--panel);border-bottom:1px solid var(--line);padding:8px 14px}
.now-id{display:flex;flex-direction:column;gap:1px;min-width:0}
.who{display:flex;align-items:center;gap:7px;font-size:15px}
.dot{width:9px;height:9px;background:var(--bad);flex:none;display:inline-block}.dot.ok{background:var(--ok)}
.now-id small{color:var(--ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rolechip{border:1px solid var(--line);background:none;border-radius:2px;padding:1px 6px;font-size:11.5px;color:var(--ink2);min-height:0}
.stale{background:var(--bad);color:var(--on-bad);border-radius:2px;padding:1px 6px;font-size:11px;font-weight:600}
.err{grid-column:1/-1;color:var(--bad);font-size:12px}.err:empty{display:none}
.now-job{min-width:0;display:grid;gap:4px}
.now-title{display:flex;align-items:baseline;gap:9px;min-width:0;flex-wrap:wrap}
.now-title b{font-size:15.5px;overflow-wrap:anywhere}.eta{color:var(--ink2)}
.meter{height:5px;background:var(--sunk);border:1px solid var(--soft)}
.meter i{display:block;height:100%;background:var(--accent);width:0}
.now-why{color:var(--ink2);font-size:.93em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vitals{display:flex;gap:12px}
.vital{display:grid;grid-template-columns:auto auto;gap:1px 5px;align-items:center;font-size:12.5px}
.vital svg,.tabbar svg{width:13px;height:13px;color:var(--ink3)}
.vital i{grid-column:1/3;height:3px;background:var(--sunk);display:block}
.vital i b{display:block;height:100%;width:0;background:var(--ink3)}
.vital.low svg{color:var(--bad)}.vital.low i b{background:var(--bad)}
.now-btns{display:flex;gap:6px}
body.is-offline .vitals,body.is-offline #mapcv,body.is-offline #mapmk,body.is-offline #inventory .cell{opacity:.5;filter:grayscale(.7)}
body.is-stale .dock,body.is-stale .now-job{opacity:.6}
.alerts{grid-area:alert}
.alert{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:6px 14px;align-items:center;padding:9px 14px;border-bottom:1px solid var(--line);background:var(--warn-soft)}
.alert.crit{background:var(--bad-soft)}
.lab{font:700 11px/1 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;padding:5px 8px;border-radius:2px;background:var(--warn);color:var(--on-warn)}
.alert.crit .lab{background:var(--bad);color:var(--on-bad)}
.alert p{overflow-wrap:anywhere}.alert .sub{display:block;color:var(--ink2);font-size:.92em}
.acts{display:flex;gap:6px;flex-wrap:wrap}
.link{display:flex;gap:12px;align-items:flex-start;padding:9px 14px;border-bottom:1px solid var(--line);background:var(--warn-soft)}
.link.link-bad,.link.link-down,.link.link-dead{background:var(--bad-soft)}
.link .spin{flex:none;width:16px;height:16px;margin-top:2px;border-radius:50%;border:3px solid var(--line);border-top-color:var(--warn);animation:spin 1s linear infinite}
.link.link-dead .spin{animation:none;border-color:var(--bad)}
@keyframes spin{to{transform:rotate(360deg)}}
.link .lt{font-weight:700}.link .kv{margin-top:4px}
.link .signin{margin-top:6px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.link .code{font:700 18px/1.2 ui-monospace,monospace;letter-spacing:.12em;padding:2px 8px;border:1px dashed var(--accent);border-radius:4px}
.stage{grid-area:stage;position:relative;min-height:0;overflow:hidden;background:var(--void)}
.mapscreen{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
.mapscreen canvas{position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;touch-action:none}#mapmk{pointer-events:none}
.tools,.mapctl{position:absolute;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line);border-radius:4px;overflow:hidden}
.tools{left:10px;top:10px}.mapctl{right:10px;bottom:10px}
.tools button,.mapctl button{border:0;border-radius:0;background:none;min-width:48px;min-height:40px;padding:4px;font-size:11px;color:var(--ink2)}
.tools button+button,.mapctl button+button{border-top:1px solid var(--soft)}
.tools button.on,.mapctl button.on{background:var(--accent);color:var(--on-accent)}
.maplayers{position:absolute;right:68px;bottom:10px;width:250px;max-height:calc(100% - 20px);overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:8px 12px;box-shadow:var(--shadow);font-size:12px}
.maplayers h3,.grp h3,.kv h3,.adv h3{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink3);margin:4px 0}
.opts{display:flex;flex-wrap:wrap;gap:3px 10px}.opts label{white-space:nowrap}
.maplayers i{display:inline-block;width:9px;height:9px;margin:0 5px 0 2px;vertical-align:middle}
.mapslice{position:absolute;left:68px;right:68px;bottom:10px;display:flex;gap:6px;align-items:center;background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:4px 6px}
.mapslice input{flex:1;min-width:0}
.mapstatus{position:absolute;left:68px;top:12px;max-width:calc(100% - 140px);color:var(--ink2);font:12px ui-monospace,monospace;background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:2px 8px;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mapstatus:empty{display:none}
.sheet,.card{background:var(--panel);border:1px solid var(--line);border-radius:4px;box-shadow:var(--shadow);padding:12px;display:flex;flex-direction:column;gap:8px;overflow:auto;user-select:text;-webkit-user-select:text}
.sheet{position:absolute;right:68px;top:10px;width:340px;max-height:calc(100% - 20px);z-index:4}
.card{grid-area:stage;align-self:start;justify-self:start;margin:10px 0 0 68px;z-index:6;width:360px;max-height:calc(100% - 20px)}
.card.bringsheet{justify-self:end;margin:10px 10px 0 0;z-index:5}
.card header,.sheethead{display:flex;gap:8px;align-items:flex-start}
.card header h3{font-size:14.5px;flex:1;min-width:0;overflow-wrap:anywhere}.card header .sub{display:block;font-weight:400;color:var(--ink2);font-size:12.5px}
.sheethead b{flex:1;overflow-wrap:anywhere}
.xbtn{border:0;background:none;font-size:18px;line-height:1;color:var(--ink3);padding:2px 6px;min-height:0}
.sheetbox{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center}.sheetbox input{width:76px}
.act.off{opacity:.5}.acts .why{flex-basis:100%;color:var(--bad);font-size:12px}
.cmdline{font-size:12.5px;background:var(--sunk);border:1px solid var(--soft);border-radius:4px;padding:6px 8px;overflow-wrap:anywhere;white-space:pre-wrap}
.checks{display:grid;gap:4px}
.checks li{display:grid;grid-template-columns:14px minmax(0,1fr);gap:6px;font-size:.95em;overflow-wrap:anywhere}
.checks li::before{content:"";width:8px;height:8px;margin-top:5px;background:var(--ok)}
.checks li.info::before{background:var(--accent)}.checks li.warn::before{background:var(--warn)}.checks li.no::before{background:var(--bad)}.checks li.no{color:var(--bad)}
.cmdbar{grid-area:cmd;position:relative;background:var(--panel);border-top:1px solid var(--line);padding:8px 12px;display:flex;flex-direction:column;gap:6px;min-width:0}
.replies{color:var(--ink2);max-height:3.2em;overflow:hidden}
.chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none}
.cmdform{display:flex;gap:6px}
.cmdin{flex:1;min-width:0;display:flex;align-items:center;background:var(--sunk);border:1px solid var(--line);border-radius:4px;padding-left:9px}
.cmdin:focus-within{border-color:var(--accent)}
.cmdin span{font:600 14px ui-monospace,monospace;color:var(--accent)}
.cmdin input{flex:1;min-width:0;border:0;background:none;padding:7px 8px;font-family:ui-monospace,monospace;font-size:13px;outline:none}
.pal{position:absolute;z-index:7;left:12px;right:12px;bottom:calc(100% - 4px);max-height:300px;overflow:auto;background:var(--raised);border:1px solid var(--line);border-radius:4px;box-shadow:var(--shadow)}
.pal .ph{font-size:11px;color:var(--ink3);text-transform:uppercase;padding:4px 10px}
.pal button{display:grid;grid-template-columns:170px minmax(0,1fr);gap:10px;width:100%;text-align:left;border:0;border-radius:0;background:none;padding:6px 10px}
.pal button:hover,.pal button:focus-visible{background:var(--accent-soft)}
.pal button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink2)}
.dock{grid-area:dock;display:flex;flex-direction:column;min-height:0;min-width:0;background:var(--panel);border-left:1px solid var(--line)}
.docktabs{display:flex;border-bottom:1px solid var(--line)}
.docktabs button{flex:1;border:0;border-radius:0;background:none;padding:9px 4px;color:var(--ink2);border-bottom:2px solid transparent;margin-bottom:-1px}
.docktabs button.on{color:var(--ink);font-weight:600;border-bottom-color:var(--accent)}
.n{font:600 10.5px ui-monospace,monospace;background:var(--warn);color:var(--on-warn);padding:1px 5px;border-radius:2px;margin-left:4px}
.panel{display:none;flex:1;min-height:0;overflow:auto;padding:12px 14px 20px;gap:14px;flex-direction:column}
[data-dock="activity"] #p-activity,[data-dock="items"] #p-items,[data-dock="designs"] #p-designs,[data-dock="settings"] #p-settings,[data-dock="advanced"] #p-advanced{display:flex}
[data-dock="designs"] .app{grid-template-columns:minmax(0,1fr) min(720px,62%)}
.dg-view{display:flex;flex-direction:column;gap:6px}.dg-view[hidden]{display:none}
.dg-stage{position:relative;height:min(460px,52vh);background:var(--sunk);border:1px solid var(--line);border-radius:4px;overflow:hidden}
.dg-stage canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab}
.dg-msg{position:absolute;inset:auto 8px 8px 8px;color:var(--ink2);font-size:13px}
.dg-tools label{display:inline-flex;gap:4px;align-items:center}.dg-cut input{width:120px}
.dg-diff{color:var(--ink2)}.dg-card{border:1px solid var(--accent);border-radius:8px;padding:8px 10px;margin:0 0 8px}.dg-card #dg-rtitle{color:var(--accent)}.dg-chmsg.bad{color:var(--bad)}
.dg-list{display:flex;flex-direction:column;gap:4px}
.dg-item{display:grid;gap:2px;text-align:left;width:100%;background:none;border:1px solid var(--line);border-radius:4px;padding:6px 9px}
.dg-item.on{border-color:var(--accent);background:var(--accent-soft)}
.dg-bridge input{min-width:0;flex:1 1 9em}.dg-versions{display:flex;flex-direction:column;gap:3px;font-size:13px}
.dg-ver{display:flex;gap:8px;align-items:center}.dg-ver.on{font-weight:600}.dg-ver .grow,.row .grow{flex:1;min-width:0}
.dg-bomt{display:grid;grid-template-columns:minmax(9em,1.4fr) repeat(4,minmax(3.2em,auto)) minmax(10em,2fr);font-size:13px;border-top:1px solid var(--line)}
.dg-br{display:contents}.dg-br>*{padding:4px 6px;border-bottom:1px solid var(--line);min-width:0}.dg-br.hd>*{color:var(--ink2);font-size:12px}
.dg-bn{text-align:right;font-variant-numeric:tabular-nums}.dg-br.miss .dg-bm{color:var(--bad,#e5534b);font-weight:600}.dg-br.on>*{background:var(--accent-soft)}
.dg-bk{display:flex;gap:6px;align-items:center;cursor:pointer}.dg-bk img{width:16px;height:16px;image-rendering:pixelated}
.dg-swap{display:flex;gap:4px;flex-wrap:wrap;margin-top:3px}.dg-swap select{min-width:0;flex:1 1 9em}
.linkish{border:0;background:none;padding:0;color:var(--accent);min-height:0}
.p-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.p-head h2{font-size:15px;flex:1}
.grp h3{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-bottom:5px;border-bottom:1px solid var(--soft)}
.grp h3 .sp{flex:1}.grp h3 label,.grp h3 button{text-transform:none;letter-spacing:0;font-weight:400;color:var(--ink2)}
.grp summary{cursor:pointer;color:var(--ink2)}
.sum{color:var(--ink2);overflow-wrap:anywhere}
.filters{display:flex;gap:5px 8px;flex-wrap:wrap;align-items:center;margin-bottom:6px}.filters input[type=search]{flex:1;min-width:120px}
.jb,.awg{display:flex;flex-direction:column;gap:4px;padding:8px 0;border-bottom:1px solid var(--soft);overflow-wrap:anywhere}
.jbh,.awgh{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}.jbh b,.awgh b{font-weight:600}
.jbh time,.awgh time{margin-left:auto;color:var(--ink3);font-size:.9em}
.end,.why{color:var(--ink2);font-size:.93em}
.awl{font-size:.93em;color:var(--ink2);padding-left:6px;border-left:3px solid var(--soft)}
.awl.sev-notable{border-left-color:var(--warn)}.awl.sev-alert{border-left-color:var(--bad)}
[data-lvl="0"] .awl.sev-notable,[data-lvl="0"] .awl.sev-info,[data-lvl="1"] .awl.sev-info,[data-lvl="0"] .facts,[data-lvl="1"] .facts,.awfold{display:none}
[data-lvl="3"] .awfold{display:flex;flex-wrap:wrap;gap:6px}
.got{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}.got .meter i{background:var(--warn)}
.awg.auto .awgh b{font-weight:400;color:var(--ink3)}
.awask{display:flex;flex-direction:column;gap:6px;border:1px solid var(--accent);border-radius:4px;padding:8px}
.awask button{white-space:normal;text-align:left}
.log{font-size:11.5px;line-height:1.5;background:var(--sunk);border:1px solid var(--soft);border-radius:4px;padding:8px 10px;max-height:420px;overflow:auto;color:var(--ink2)}
.ivs{display:flex;flex-direction:column;gap:10px}
.inv{display:flex;gap:10px;align-items:flex-start;max-width:480px}
.equip{display:grid;grid-template-columns:1fr;gap:3px;width:40px;flex:none}.slots{flex:1;min-width:0}
.grid9{display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:3px}.hotbar{margin-top:7px}
.cell{position:relative;aspect-ratio:1;min-width:0;min-height:0;padding:0;background:var(--slot);border:1px solid var(--line);border-radius:2px;overflow:hidden;color:var(--ink)}
.cell svg{position:absolute;left:17%;top:17%;width:66%;height:66%;fill:currentColor}
.cell.empty svg,.cell.empty img.ic,.cell.tex svg{visibility:hidden}
.cell img.ic{position:absolute;left:11%;top:11%;width:78%;height:78%;object-fit:contain;image-rendering:pixelated;pointer-events:none}
.cell.tex .ab{display:none}
.cell.eq.empty{background-image:linear-gradient(135deg,transparent 46%,var(--line) 47%,var(--line) 53%,transparent 54%)}
.cell.sel{outline:2px solid var(--accent);outline-offset:-1px}.cell.picked{box-shadow:0 0 0 2px var(--ink) inset}
.cell .ab{position:absolute;left:2px;top:1px;font:600 9px/1 system-ui,sans-serif;opacity:.8}
.cell .ct{position:absolute;right:2px;bottom:3px;font:700 11px/1 system-ui,sans-serif;font-style:normal;color:#fff;text-shadow:0 0 2px #000,1px 1px 0 #000}
.cell .dur{position:absolute;left:3px;right:3px;bottom:2px;height:3px;background:#000a}.cell .dur>span{display:block;height:100%}
.iteminfo{background:var(--raised);border:1px solid var(--soft);border-radius:4px;padding:9px 10px;white-space:pre-wrap;min-height:2.8em}
.stres,.stcats{display:flex;flex-direction:column;gap:6px}.stres:empty{display:none}
.st-item{border-bottom:1px solid var(--soft);padding:6px 0;display:flex;flex-direction:column;gap:3px}
.st-head{display:flex;align-items:center;gap:8px}.st-head b{flex:1;min-width:0;overflow-wrap:anywhere}
.st-head img.ic{width:24px;height:24px;image-rendering:pixelated;object-fit:contain}
.st-total{font-weight:600;font-variant-numeric:tabular-nums}.st-place{font-size:.93em;color:var(--ink2);overflow-wrap:anywhere}
.st-cat{text-align:left}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.94em}
th{font:600 11px system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;color:var(--ink3);text-align:left}
th,td{padding:5px 8px 5px 0;border-bottom:1px solid var(--soft);vertical-align:top}
td input[type=number],td input[type=text]{width:80px}
tr.grp td{color:var(--accent);text-transform:uppercase;font-size:11.5px;letter-spacing:.05em;padding-top:12px}
tr.changed>td:first-child{box-shadow:inset 3px 0 0 var(--accent)}
.setctl{white-space:nowrap}
.sw{position:relative;display:inline-block;width:38px;height:22px;vertical-align:middle}
.sw input{opacity:0;width:0;height:0;position:absolute}
.sw span{position:absolute;inset:0;background:var(--sunk);border:1px solid var(--line);border-radius:2px}
.sw span::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;background:var(--ink3);transition:transform .12s}
.sw input:checked+span{background:var(--accent-soft);border-color:var(--accent)}.sw input:checked+span::after{transform:translateX(16px);background:var(--accent)}
.sw input:focus-visible+span{outline:2px solid var(--accent)}
.modes{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.mode.on{border-color:var(--accent);color:var(--accent)}
.linkrow{display:flex;justify-content:space-between;align-items:center;gap:10px}
.subtabs{display:flex;gap:5px;flex-wrap:wrap}
.adv{display:none;flex-direction:column;gap:10px}
[data-sub="all"] #a-all,[data-sub="log"] #a-log,[data-sub="proc"] #a-proc,[data-sub="diag"] #a-diag,[data-sub="access"] #a-access,[data-sub="ref"] #a-ref{display:flex}
.kvs{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
.kv{margin:0;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:2px 10px;align-content:start}
.kv h3,.kv .wide{grid-column:1/3}.kv dt{color:var(--ink3)}.kv dd{margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
ol.stack li{padding:6px 0;border-bottom:1px solid var(--soft);overflow-wrap:anywhere}
.stopbtn{margin-left:6px}
.ro{display:none}[data-role="member"] .ro,[data-role="guest"] .ro{display:inline}
[data-role="member"] [data-need="owner"],[data-role="guest"] [data-need]{display:none!important}
[data-role="member"] .setctl,[data-role="guest"] .setctl,[data-role="member"] #aw-bot,[data-role="guest"] #aw-bot{pointer-events:none;opacity:.55}
.menu{position:fixed;z-index:20;min-width:200px;max-width:min(300px,calc(100vw - 8px));background:var(--panel);border:1px solid var(--line);border-radius:4px;box-shadow:var(--shadow);padding:4px;display:flex;flex-direction:column;gap:2px}
.menu .mt{font-size:12px;color:var(--ink3);padding:4px 8px;overflow-wrap:anywhere}
.menu .mi{text-align:left;min-height:38px;border-color:transparent;background:none}.menu .mi:hover{background:var(--raised)}
.menu .danger{color:var(--bad)}.menu .note{color:var(--warn);padding:4px 8px}
.toast{position:fixed;z-index:30;left:50%;bottom:76px;transform:translateX(-50%);max-width:min(520px,calc(100vw - 32px));background:var(--ink);color:var(--bg);border-radius:4px;padding:7px 13px;font-size:13px;white-space:pre-wrap;box-shadow:var(--shadow)}
.tabbar{grid-area:tabs;display:none;grid-template-columns:repeat(6,1fr);background:var(--panel);border-top:1px solid var(--line)}
.tabbar button{border:0;border-radius:0;background:none;display:grid;justify-items:center;gap:2px;padding:8px 2px 9px;font-size:11px;color:var(--ink3);position:relative}
.tabbar button.on{color:var(--accent);font-weight:600}
.tabbar svg{width:18px;height:18px;color:inherit}
.tabbar .go svg{background:var(--accent);color:var(--on-accent);padding:5px;width:30px;height:30px;border-radius:4px;margin-top:-3px}
.tabbar .n{position:absolute;top:4px;left:calc(50% + 6px)}
${PHONE}{
body{font-size:15px}
.app{grid-template-columns:minmax(0,1fr);grid-template-areas:"now" "alert" "main" "tabs"}
[data-dock="advanced"] .app,[data-dock="designs"] .app{grid-template-columns:minmax(0,1fr)}
.stage,.dock,.cmdbar,.card{grid-area:main}
:root:not([data-tab="map"]) .stage,[data-tab="map"] .dock,.docktabs{display:none}
[data-tab="more"] .docktabs{display:flex}
.tabbar{display:grid}
.now{grid-template-columns:minmax(0,1fr) auto;padding:10px 14px;gap:8px 10px}
.now-id{grid-column:1/3;flex-direction:row;align-items:baseline;gap:8px;flex-wrap:wrap}
.now-job{grid-column:1/3}.now-why{white-space:normal}
.vitals{grid-column:1/3;justify-content:space-between}
.now-btns{grid-column:1/3}.now-btns button{flex:1}
:root:not([data-tab="now"]) .now{padding:6px 14px}
:root:not([data-tab="now"]) .now-id,:root:not([data-tab="now"]) .vitals,:root:not([data-tab="now"]) .now-why,:root:not([data-tab="now"]) .meter,:root:not([data-tab="now"]) .eta,:root:not([data-tab="now"]) #btn-pause,:root:not([data-tab="now"]) #btn-resume{display:none}
:root:not([data-tab="now"]) .now-job{grid-column:1}:root:not([data-tab="now"]) .now-btns{grid-column:2}:root:not([data-tab="now"]) .now-btns button{flex:none}
.alert{grid-template-columns:minmax(0,1fr)}.alert .lab{justify-self:start}.alert .acts{grid-column:1}.alert .acts button{flex:1 1 auto;min-height:38px}
.cmdbar{display:none;align-self:end;z-index:8;border:1px solid var(--line);border-bottom:0;border-radius:12px 12px 0 0;box-shadow:var(--shadow);padding:14px}
[data-cmd="open"] .cmdbar{display:flex}
.pal{position:static;order:-1;box-shadow:none;max-height:240px}.pal button{grid-template-columns:minmax(0,1fr);gap:0;padding:8px 10px}
.cmdin input{font-size:16px}.replies{display:none}
.card,.card.bringsheet{align-self:end;justify-self:stretch;margin:0;width:auto;max-height:75%;border-width:1px 0 0;border-radius:12px 12px 0 0;padding:14px}
.sheet{left:0;right:0;top:auto;bottom:0;width:auto;max-height:62%;border-radius:12px 12px 0 0}
button,.btn{min-height:38px}.btn.small,button.small{min-height:32px}.chip{min-height:34px}
.panel{padding:12px 14px 24px}
.dg-stage{height:58vh}
.dg-bomt{grid-template-columns:minmax(0,1fr) repeat(3,auto)}.dg-bc{display:none}.dg-br .dg-bhow{grid-column:1/-1;padding-top:0}
.toast{bottom:84px}
}
`;

/** Where the page's modules are: the entry and every module to preload (assets.ts ClientModules). */
export interface PageModules {
  entry: string;
  preload: string[];
}

/** The modules of this process. */
export function pageModules(): PageModules {
  const m = clientModules();
  return { entry: m.url(ENTRY_MODULE), preload: m.urls() };
}

/** `role`: the signed-in device's (decision 0155), so the page hides what it may not use before GET /api/me answers. */
export function renderPanelPage(s: PanelState, mods: PageModules = pageModules(), role?: 'owner' | 'member' | 'guest'): string {
  const name = esc(s.bot.name || 'BedrockBot');
  // Track PH1: the page's version (its modules' hash): the stream's hello says the bot's, another one reloads the page
  const ver = /\/ui\/([\w-]+)\//.exec(mods.entry)?.[1];
  return `<!doctype html>
<html lang="en" data-theme="dark"${role ? ` data-role="${role}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>BedrockBot panel</title>
<script>${THEME_BOOT}${VIEW_BOOT}</script>
<style>${CSS}</style>
${mods.preload.map((u) => `<link rel="modulepreload" href="${esc(u)}">`).join('\n')}
</head>
<body data-panel="v${s.v}"${ver ? ` data-ui="${esc(ver)}"` : ''}>
${glyphDefs()}${uiIcons()}
<div class="app" id="app">
<header class="now" id="now">
  <div class="now-id"><span class="who"><span id="dot" class="dot${s.bot.healthy ? ' ok' : ''}"></span><b id="botname">${name}</b><button type="button" id="rolechip" class="rolechip" data-go="advanced" data-sub="access" title="who is signed in: opens Access" hidden></button><span id="stale" class="stale" hidden>stale</span></span><small id="now-where">-</small></div>
  <div class="now-job"><div class="now-title"><span id="now-pill" class="pill">idle</span><b id="now-what">-</b><span id="now-count" class="num"></span><span id="now-eta" class="eta"></span></div><div class="meter" id="now-meter" hidden><i id="now-bar"></i></div><div class="now-why" id="now-why"></div></div>
  <div class="vitals" aria-label="vitals">${vital('health', 'heart', 'health of 20')}${vital('food', 'food', 'food of 20')}${vital('armour', 'shield', 'armour points of 20')}${vital('slots', 'slots', 'free inventory slots of 36')}</div>
  <div class="now-btns">${btn('btn-pause', 'Pause', 'hold every command (!pause)', 'btn', 'member')}${btn('btn-resume', 'Resume', 'go on (!resume)', 'btn', 'member')}${btn('btn-stop', 'Stop', 'stop the current job (!stop)', 'btn danger', 'member')}</div>
  <span id="err" class="err"></span>
</header>
<div class="alerts" id="alerts">
  <section id="panel-link" class="link" role="status" aria-live="polite"${s.link.phase === 'online' ? ' hidden' : ''}><span class="spin" aria-hidden="true"></span><div class="grow"><div class="lt" id="link-title">${esc(s.link.phase)}</div><div id="link-detail" class="small"></div><dl class="kv small" id="link-rows"></dl><div id="link-signin" class="signin" hidden><a id="link-url" target="_blank" rel="noopener noreferrer">open the sign-in page</a><span>code <span id="link-code" class="code"></span></span></div></div></section>
  <div id="alert" class="alert" role="alert" hidden><span id="al-lab" class="lab"></span><p><b id="al-text"></b><span id="al-sub" class="sub"></span></p><div id="al-acts" class="acts"></div></div>
</div>
<main class="stage" id="stage">${mapScreenHtml()}</main>
${previewHtml()}
${bringSheetHtml()}
<div class="cmdbar" id="cmdbar">
  <pre id="replies" class="replies"></pre>
  <div id="palette" class="pal" hidden></div>
  <div class="chips" id="quick" data-need="member">${s.quick.map((q) => `<button type="button" class="q chip" data-cmd="${esc(q)}" title="${esc(q)}">${esc(CHIP_LABELS[q] ?? q)}</button>`).join('')}</div>
  <form class="cmdform" id="cmdform" autocomplete="off" data-need="member"><label class="cmdin"><span>!</span><input id="cmd" placeholder="goto farm, get 32 iron_ingot, bring torch 16, or plain words" aria-label="command" maxlength="1160" autocapitalize="off" spellcheck="false"></label><button type="submit" class="btn primary">Preview</button></form>
</div>
<aside class="dock" id="dock">
  <nav class="docktabs" role="tablist">${DOCKS.map((d) => `<button type="button" role="tab" id="dt-${d}" data-go="${d}">${DOCK_LABELS[d]}${d === 'activity' ? '<span id="dt-n" class="n" hidden></span>' : ''}</button>`).join('')}</nav>
  ${activityHtml()}
  ${itemsHtml()}
  ${designsHtml()}
  ${settingsTabHtml(s)}
  ${advancedHtml(s)}
</aside>
<nav class="tabbar" id="tabbar" role="tablist"><button type="button" id="tb-now" data-tab="now">${icon('now')}Now<span id="tb-n" class="n" hidden></span></button><button type="button" id="tb-map" data-tab="map">${icon('map')}Map</button><button type="button" id="tb-cmd" class="go" data-tab="cmd" data-need="member">${icon('cmd')}Command</button><button type="button" id="tb-items" data-tab="items">${icon('items')}Items</button><button type="button" id="tb-designs" data-tab="designs">${icon('designs')}Designs</button><button type="button" id="tb-more" data-tab="more">${icon('more')}More</button></nav>
</div>
<div id="menu" class="menu" role="menu" hidden></div>
<div id="toast" class="toast" role="status" hidden></div>
<script type="application/json" id="modes-data">${scriptJson(modesData())}</script>
<script type="application/json" id="initial">${scriptJson(liteState(s))}</script>
<script type="module" src="${esc(mods.entry)}"></script>
</body>
</html>
`;
}
