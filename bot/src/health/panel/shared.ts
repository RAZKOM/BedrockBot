// The panel's shared file (docs/panel.md "Files", decision 0061): constants and wire types that the
// server (Node) and the page's browser modules (health/panel/client/) both import. Rules, checked by
// test/unit/health/panel-modules.test.ts:
//   - no runtime import at all: only `export type ... from` (erased when the server strips the types,
//     so the browser never asks for a server module);
//   - plain values only (numbers, strings, frozen arrays): no Node API, no DOM.

/** The page's poll of /api/state?lite=1 when the stream is not used (fallback), and while the tab is hidden. */
export const POLL_MS = 2000;
export const HIDDEN_POLL_MS = 10_000;
/** Decision 0062: the map screen asks for its tiles this often only while the stream does not deliver (fallback). */
export const MAP_POLL_MS = 2000;

// ---- decision 0062: the map screen (docs/map.md) ------------------------------------------------------

/** Stream topics of the map (health/map/live.ts): tile changes (event) and the overlays (state). */
export const MAP_TOPIC = 'map';
export const MAP_LIVE_TOPIC = 'map-live';
/** Routes of the map screen (behind the sign-in). */
export const MAP_TILES_PATH = '/api/map/tiles';
export const MAP_SLICE_PATH = '/api/map/slice';
/** Largest window radius (chunks) of a tiles fetch and of a slice. */
export const MAP_TILES_MAX_R = 16;
export const MAP_SLICE_MAX_R = 8;
/** A registered window lives this long after its last fetch; the page fetches (0 tiles when nothing changed) every WINDOW_TOUCH_MS. */
export const WINDOW_TTL_MS = 120_000;
export const WINDOW_TOUCH_MS = 45_000;
/** The map's marks (chests, ores, beds ...) are fetched again this often while the map shows. */
export const MARKS_REFRESH_MS = 15_000;
/** Track MP2: a herd's ring fades over this long after it was seen (ms); a wild one then goes (marks.ts). */
export const HERD_MAP_MS = 600_000;
/** Top-face textures: GET /tex/<block>.png (16 x 16). */
export const TEX_PREFIX = '/tex/';
/** localStorage keys: the dock's tab (decision 0156), the map's overlays and layer. */
export const VIEW_KEY = 'bbpanel-view';
export const MAP_PREFS_KEY = 'bbpanel-map';
// ---- the map's overview and the kept tiles (docs/dev/map.md "Overview", decision 0141) ---------------
/** GET ?lvl=&rect=rx0,rz0,rx1,rz1[&sq=rx,rz,ver;...][&pal=]: coarse squares (regions of 32 x 32 chunks) of every chunk the cache holds. */
export const MAP_OVERVIEW_PATH = '/api/map/overview';
/** Overview levels in blocks per pixel: 4 (a square is 128 x 128 pixels) and 16 (one pixel a chunk: 32 x 32). */
export const OVERVIEW_FINE = 4;
export const OVERVIEW_COARSE = 16;
/** Squares one overview answer carries at most, per level (the rest come in the next ask). */
export const OVERVIEW_BATCH_FINE = 6;
export const OVERVIEW_BATCH_COARSE = 64;
/** While the overview shows, the page asks for its index this often; the server rebuilds a changed square at most this often. */
export const OVERVIEW_REFRESH_MS = 30_000;
/** Tiles the map screen keeps (an LRU): about 2 windows of radius 16, or 25 of radius 4; about 15 KB each in a browser. */
export const MAP_TILES_KEEP = 2048;
// ---- the live positions and the faces (docs/dev/map.md "Live positions", decision 0161) --------------
/** The positions topic (state: the bot, the players and the nearby mobs; sampled while a page with the map on screen listens). */
export const POSITIONS_TOPIC = 'positions';
/** The server samples the positions this often (about 10 a second). */
export const POSITIONS_SAMPLE_MS = 100;
/** GET /api/face/<id>?v=<ver>: a player's face, 8 x 8 PNG (id: `bot` or the runtime id the positions carry). */
export const FACE_PATH = '/api/face/';
// ---- decision 0065: storage as a database (docs/storage.md) ------------------------------------------

/** The storage topic (state: the summary, deltas on chest memory / inventory changes) and its routes. */
export const STORAGE_TOPIC = 'storage';
export const STORAGE_PATH = '/api/storage';
export const STORAGE_SEARCH_PATH = '/api/storage/search';
export const STORAGE_CONTAINER_PATH = '/api/storage/container';
// ---- the job queue and the standing goals (docs/queue.md, decision 0115) -------------------------

/** The jobs topic (state: the queue and the goals, refreshed on every queue change) and its poll route. */
export const JOBS_TOPIC = 'jobs';
export const JOBS_PATH = '/api/jobs';
/** The page polls /api/jobs this often while the stream does not deliver. */
export const JOBS_POLL_MS = 3000;

// ---- away mode (docs/away.md, decision 0116) -------------------------------------------------------
/** The timeline of a window (?since=<ms>|hours=<h>&group=job|hour&tz=<min>), the away block with every kept note, the service worker. */
export const TIMELINE_PATH = '/api/timeline';
export const AWAY_PATH = '/api/away';
export const SW_PATH = '/sw.js';
/** localStorage keys: when the owner last looked (ms), the device's notification switch, the newest note shown (ts). */
export const SEEN_KEY = 'bbpanel-seen';
export const NOTIFY_KEY = 'bbpanel-notify';
export const NOTED_KEY = 'bbpanel-noted';
/** Activity fetches its timeline again at most this often while the mark moves. */
export const AWAY_REFRESH_MS = 3000;
/** A note older than this when the page first sees it is listed, not notified (a page opened later is not a burst of pings). */
export const NOTE_FRESH_MS = 10 * 60_000;
/** Diagnostics reads the Discord lines (GET /api/away) this often while it shows (never streamed). */
export const AWAY_DISCORD_MS = 10_000;

// ---- the Designs screen (docs/panel.md "Designs", decision 0170 addendum) ------------------------------
/** The designs topic (state: the saved designs, the presets, the spend, the call in flight) and its routes. */
export const DESIGNS_TOPIC = 'designs';
export const DESIGNS_PATH = '/api/designs';
/** ?name=<design>[&rev=<n>] or ?preset=<name>: one version (or a preset) for the 3D view. */
export const DESIGN_VIEW_PATH = '/api/designs/view';
/** Track DG6: a design version's bill now (the screen asks it again when the stock changes). */
export const DESIGN_BILL_PATH = '/api/designs/bill';
/** decision 0061 addendum 2: GET <prefix><key>.png, a view's texture atlas (its key from the view's `tex`), kept as immutable. */
export const DESIGN_ATLAS_PREFIX = '/api/designs/atlas/';
/**
 * decision 0170 addendum 5: a large view's cells go as runs over its frame (designs.ts packView, client/scene.ts
 * unpackView), each run's kinds one character a cell from these (two when the view has more kinds than characters).
 */
export const VIEW_KIND_CHARS = '#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~';
/** The Designs screen's "game textures" switch, per device (localStorage; off unless set to 1). */
export const DESIGN_TEX_KEY = 'bbpanel-dgtex';
/** Track PH1: the page version this browser last reloaded for (a page reloads once per version, never in a loop). */
export const RELOADED_KEY = 'bbpanel-reloaded';
/** The page polls /api/designs this often while the Designs screen shows and the stream does not deliver. */
export const DESIGNS_POLL_MS = 5000;
/**
 * Track DG7: the longest command POST /api/cmd takes (characters, the `!` and the arguments; routes.ts refuses a longer
 * one with a 400). The Designs screen's word boxes are cut to it, less their command's own words.
 */
export const COMMAND_MAX = 256;
/**
 * Track BD2: the words a `!design` takes from the panel or POST /api/cmd (a castle's words did not fit the 256 of a
 * command: the game's chat line, which the game chat keeps); the line may be this long with room for its head
 * (`!design change <name> `, `!design at x y z `, `!design bridge ... to ... using ... `).
 */
export const DESIGN_WORDS_MAX = 1000;
export const DESIGN_COMMAND_MAX = DESIGN_WORDS_MAX + 160;
/** Track BD2: the longest command POST /api/cmd takes for this line: a `!design` line's own, else COMMAND_MAX. */
export function commandMax(text: string): number {
  return /^!?\s*design(\s|$)/i.test(text.trim()) ? DESIGN_COMMAND_MAX : COMMAND_MAX;
}
/**
 * The panel's one outside library (health/panel/vendor.ts): three.js from the installed package, under VENDOR_PREFIX;
 * the page imports THREE_URL only when Designs opens (client/boot.ts). THREE_VERSION is the package's (a guard test).
 */
export const VENDOR_PREFIX = '/vendor/';
export const THREE_VERSION = '0.187.0';
export const THREE_DIR = `${VENDOR_PREFIX}three-${THREE_VERSION}/`;
export const THREE_URL = `${THREE_DIR}three.module.js`;
/** The files of the package that are served (three.module.js imports ./three.core.js). */
export const THREE_FILES = Object.freeze(['three.module.js', 'three.core.js'] as const);

/** what GET /api/away adds to the away block: the Discord lines, as `!notify` and `!discord` say them. */
export interface AwayDiscord {
  /** The webhook's line (`!notify`), absent when the webhook is not wired. */
  discord?: string;
  /** The Discord bot's lines (`!discord`), absent when the bot is not wired. */
  discordBot?: string[];
}

/**
 * Decision 0156: the dock's tabs (VIEW_KEY keeps the choice). The map is no tab: a desktop always shows it beside the
 * dock; a phone shows one of its own tabs (PHONE_TABS) and always opens on `now`.
 */
export const DOCKS = ['activity', 'items', 'designs', 'settings', 'advanced'] as const;
export type DockName = (typeof DOCKS)[number];
/** What a module asks views.ts about: the map, or one of the dock's tabs. */
export type ViewName = 'map' | DockName;
export const PHONE_TABS = ['now', 'map', 'items', 'designs', 'more'] as const;
export type PhoneTab = (typeof PHONE_TABS)[number];
/** Advanced's sections. */
export const ADVANCED = ['all', 'log', 'proc', 'diag', 'access', 'ref'] as const;
/** A page this wide or narrower is a phone (the CSS media query and views.ts use the same number). */
export const PHONE_MAX_PX = 799;
/** Who is signed in ({ role, name, device }; 401: not signed in, decision 0155) and the signed-in devices. */
export const ME_PATH = '/api/me';
export const DEVICES_PATH = '/api/devices';
/** Decision 0158: the Discord people the bot knows (the owner's; Access's Discord list). */
export const DISCORD_PEOPLE_PATH = '/api/discord/people';
/** localStorage key: the theme. */
export const THEME_KEY = 'bbpanel-theme';

/** The item glyph classes (inventory.ts iconClassOf picks one; glyphs.ts draws each). */
export const ICON_CLASSES = ['sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'bow', 'shield', 'helmet', 'chestplate', 'leggings', 'boots', 'food', 'block', 'ore', 'box', 'bucket', 'torch', 'item'] as const;
export type IconClass = (typeof ICON_CLASSES)[number];

// ---- the push channel (stream.ts on the server, client/transport.ts in the page) --------------------

/** Server-Sent Events: GET this path (same token / cookie as every route). `?topics=a,b` picks topics, `?last=<id>` resumes. */
export const STREAM_PATH = '/api/stream';
/** The panel state topic: a snapshot on connect, then deltas (client/delta.ts). */
export const STATE_TOPIC = 'state';
/** The event topic: every new bot event (decision 0059) with its display text, published by index.ts. */
export const EVENTS_TOPIC = 'events';
/** docs/panel.md "The bot chat". */
export const CHAT_TOPIC = 'chat';
/** An owner's settings, on owners' streams alone (docs/panel.md "The bot chat"). */
export const OWNER_TOPIC = 'owner';
/** The first message of every stream (no id): what the client needs to know about the server. */
export const HELLO_EVENT = 'hello';
/** Sent when a stream has been quiet this long (so the client and any proxy know it is alive). */
export const HEARTBEAT_EVENT = 'hb';
export const HEARTBEAT_MS = 5000;
/** The client: no message for this long = the stream is broken (fall back to polling, then try again). */
export const STREAM_STALL_MS = 15_000;
/** The client: no snapshot this long after opening = a proxy buffers the stream (fall back to polling). */
export const STREAM_OPEN_MS = 6000;
/** The client: after a fallback, try the stream again after this long (doubling per failure, up to 8 min). */
export const STREAM_RETRY_MS = 30_000;
/** The server samples the panel state this often while a stream listens to it. */
export const STATE_SAMPLE_MS = 1000;

/** The hello message's data. */
export interface StreamHello {
  /** Changes on every bot start: an id from another boot cannot resume. */
  boot: string;
  /** True when the events after `last` were replayed; false = snapshots follow. */
  resumed: boolean;
  /** The topics this stream carries. */
  topics: string[];
  /** HEARTBEAT_MS of the server. */
  hb: number;
  /**
   * Track PH1: the version of the page the bot serves now (the browser modules' hash, assets.ts; the page's own is its
   * body's `data-ui`): a page of another version (left open across a restart with new code) reloads itself.
   */
  ui?: string;
}

// ---- wire types (type-only: erased before the page gets this file) ---------------------------------
export type { PanelState, PanelStateLite, PanelLink, PanelSetting, PanelChatLine, PanelBrake } from './state.ts';
export type { PanelItem, PanelInventory } from './inventory.ts';
export type { PanelMarks } from './marks.ts';
export type { PanelChestRow } from './memory.ts';
export type { MapJson, MapTileJson, CompactTileJson, SliceTileJson } from '../map/schema.ts';
export type { MapLiveJson } from '../map/data.ts';
export type { PositionsJson, PositionEntry } from './positions.ts';
export type { StorageSummary, StorageOverview, StorageSearchAnswer, StorageChange, StorageRow, StorageContainerAnswer } from './storage.ts';
export type { StoragePlace } from '../../skills/home/storage.ts';
export type { JobsSummary } from './jobs.ts';
export type { QueueView, QueueJobView, JobState } from '../../tasks/queue.ts';
export type { GoalView } from '../../tasks/goals.ts';
export type { PanelAway } from './away.ts';
export type { Note } from './notes.ts';
export type { AskView } from '../../tasks/ask.ts';
export type { Timeline, TimelineGroup, TimelineLine } from '../../events/timeline.ts';
export type { DesignsSummary, DesignRow, PresetRow, DesignView, ViewKind, DesignBillView, BillRowView, PackedCells, ViewCells, WireView } from './designs.ts';
