// Chat style: colours and multi-line blocks for the bot's chat replies.
// Guide: docs/chat-style.md. Decision: docs/decisions/0050-chat-style.md. READ THE GUIDE before you
// print more than one line or want a colour.
//
// The rules in one screen (the guide has the recipes):
//   1. This is the ONLY file that builds section-sign codes. Never type one in a reply (a unit test,
//      test/unit/chat/style.test.ts, fails on any other file that has one, except the ones that only
//      STRIP codes from names).
//   2. A one-line reply needs nothing: `reply('text')`. When the owner turns `chatColor` on, Chat.say()
//      runs colorize() over it (commands, numbers, done / failed words, a trailing note in gray).
//   3. A reply of several lines or parts (a list, a table, help) is a Doc, built with
//      `chat.layout(plainLines, (d) => { ... })`, which returns the Doc's messages when `chatLines` is on
//      and `plainLines` untouched when it is off. Write both once; never branch on the modes yourself.
//   4. The text stays readable with every code removed: strip(message) is what the tests compare, and what
//      the bot logs. Colour only ever adds emphasis, never information.
//   5. Server limits (measured on BDS 1.26.60.6, docs/chat-style.md "Limits"): a chat message of 503
//      characters is relayed, 523 is DROPPED WITHOUT AN ERROR. Every message that leaves Chat.say() is
//      at most MAX_WIRE BYTES, codes included (a section sign is 2 bytes in UTF-8, and the server counts
//      bytes: measured, docs/chat-style.md "Limits"); Doc packs to that.

const S = '§';

/**
 * Hard cap for one chat message with its codes, in UTF-8 bytes (a section sign counts 2). The server drops a longer
 * chat message silently (measured on BDS 1.26.60.6: 503 bytes relayed, 515 dropped) and disconnects the sender of a
 * longer command (505 delivered, 511 disconnected).
 */
export const MAX_WIRE = 480;

/** The size of `s` as the server counts it: UTF-8 bytes. Every limit in this module and in route.ts is measured with it. */
export function wireSize(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

/** Default size of one Doc message in bytes, codes included (Chat.finish lets this much through for a multi-line message). */
export const DOC_MESSAGE = 440;

/**
 * Size of one Doc message on the tellraw route, counted as the JSON string counts it (a newline, a quote and a
 * backslash take two characters). The command wraps the text in 37 more characters; the sum stays under
 * route.ts SLASH_MAX (a unit test checks it).
 */
export const DOC_TELLRAW = 440;

/** A section that has to be split starts a message only where its heading and this many lines fit (no heading with one line, then "(cont.)"). */
const KEEP_WITH_HEADING = 3;

/** Width of the rule lines that frame a titled Doc, in characters (about 180 pixels: narrower than any chat panel). */
export const RULE_WIDTH = 30;

/** What a piece of text means. One place decides how each looks (CODE below). */
export type Tone =
  | 'cmd' //  a command the owner can type: !get, !help settings
  | 'ok' //    good news: done, saved, on
  | 'bad' //   bad news: failed, no path, refused
  | 'warn' //  needs attention: a question, stopped, low
  | 'num' //   a number, a coordinate, a count
  | 'dim' //   context: hints, notes, units, off
  | 'head' //  the title of a block
  | 'sub' //   a section heading inside a block
  | 'name'; // a name of something: a waypoint, an item, a player

/** Dark colours (0, 1, 8) are left out on purpose: the chat background is dark. */
const CODE: Readonly<Record<Tone, string>> = {
  cmd: `${S}b`,
  ok: `${S}a`,
  bad: `${S}c`,
  warn: `${S}e`,
  num: `${S}6`,
  dim: `${S}7`,
  head: `${S}6${S}l`,
  sub: `${S}e${S}l`,
  name: `${S}d`,
};

const RESET = `${S}r`;

/** Which switches are on (the settings `chatColor` and `chatLines`). */
export interface StyleMode {
  /** Add colour codes. */
  color: boolean;
  /** Use multi-line blocks (Doc) for long answers instead of the one-line packed ones. */
  lines: boolean;
  /**
   * The replies go out as /tellraw (route.ts). A Doc then measures its messages the way the JSON counts them
   * (DOC_TELLRAW) and puts every `pairs` entry (every setting) on its own line: there is no `<Bot>` prefix and no
   * packing to save a line.
   */
  tellraw?: boolean;
}

export const PLAIN_MODE: StyleMode = { color: false, lines: false };

/** `text` in a tone when colour is on, else `text`. The code ends with a reset: nothing leaks into the next word. */
export function paint(tone: Tone, text: string, color: boolean): string {
  return color && text.length > 0 ? `${CODE[tone]}${text}${RESET}` : text;
}

/** Remove every code (the form the logs, the tests and the model see). Also a dangling trailing sign. */
export function strip(s: string): string {
  return s.replace(/§[\s\S]?/g, '');
}

/** True when the text carries codes. */
export function isStyled(s: string): boolean {
  return s.includes(S);
}

// ---- automatic colour for one-line replies --------------------------------------------------------

/** Words that colour a reply by what it says; only looked for near its start (a verdict opens a reply). */
const OK_WORDS = /\b(?:done|ok|saved|started|arrived|resumed|success(?:ful)?|completed?|ready|finished)\b/i;
const BAD_WORDS = /\b(?:failed|fail|cannot|can't|couldn't|could not|refused|unreachable|no path|not available|unknown|error|stuck|died|not safe)\b/i;
const WARN_WORDS = /\b(?:stopped|paused|cancelled|canceled|nothing to|no command|missing|low)\b/i;
const VERDICT_WINDOW = 60;

/** Matches that colour on their own: `!command`, and a number that is not part of a word or a version. */
const TOKENS = /(?<![\w/])!(?<cmd>[a-z][\w-]*)|(?<![\w.])(?<num>-?\d+(?:\.\d+)?)(?![\w.])/g;

interface Span {
  start: number;
  end: number;
  tone: Tone;
}

function spans(text: string, words: boolean): Span[] {
  const found: Span[] = [];
  for (const m of text.matchAll(TOKENS)) {
    const tone: Tone = m.groups?.cmd !== undefined ? 'cmd' : 'num';
    found.push({ start: m.index, end: m.index + m[0].length, tone });
  }
  if (words) {
    const head = text.slice(0, VERDICT_WINDOW);
    for (const [re, tone] of [[BAD_WORDS, 'bad'], [OK_WORDS, 'ok'], [WARN_WORDS, 'warn']] as const) {
      const m = re.exec(head);
      if (m && !found.some((f) => m.index < f.end && m.index + m[0].length > f.start)) {
        found.push({ start: m.index, end: m.index + m[0].length, tone });
        break; // one verdict per reply: the worst news first
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** `text` with its spans painted; `base` is the tone the surrounding text is in (it is re-opened after each span). */
function paintSpans(text: string, words: boolean, base?: Tone): string {
  let out = '';
  let at = 0;
  for (const sp of spans(text, words)) {
    out += text.slice(at, sp.start) + `${CODE[sp.tone]}${text.slice(sp.start, sp.end)}${RESET}${base ? CODE[base] : ''}`;
    at = sp.end;
  }
  return out + text.slice(at);
}

/**
 * The automatic colour of a one-line reply (Chat.say calls it when `chatColor` is on):
 * `!commands` aqua, numbers gold, one verdict word green / red / yellow near the start, and a note in
 * parentheses at the end gray. A text that already carries codes is returned unchanged. strip(colorize(x)) === x.
 */
export function colorize(text: string): string {
  if (isStyled(text) || text.length === 0) return text;
  const note = /\s\([^()]*\)$/.exec(text);
  const main = note ? text.slice(0, note.index) : text;
  const tail = note ? ` ${CODE.dim}${paintSpans(note[0].trim(), false, 'dim')}${RESET}` : '';
  return paintSpans(main, true) + tail;
}

/** `text` cut (with `...`) to at most `bytes` UTF-8 bytes, at a word (cutWords). */
export function cutTo(text: string, bytes: number): string {
  return cutWords(text, bytes, wireSize);
}

const OPENS = '([{';
const CLOSES = ')]}';
/** A cut in a list loses at most this many more characters to end after a whole item (`, ` or `; `) than after a word. */
const LIST_SLACK = 24;

/** The brackets `s` leaves open, closed in order (`a (b [c` -> `])`). */
export function openBrackets(s: string): string {
  const stack: string[] = [];
  for (const ch of s) {
    const i = OPENS.indexOf(ch);
    if (i >= 0) stack.push(CLOSES[i]!);
    else if (CLOSES.includes(ch) && stack.at(-1) === ch) stack.pop();
  }
  return stack.reverse().join('');
}

/**
 * Track RF4: a count with its noun, singular for one (`1 section`, `3 sections`; `many` for an irregular plural:
 * `plural(n, 'entry', 'entries')`). A build's log said `1 sections`.
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Track RF7 (W6): a list cut to its first items says how many more: `a, b, c, +2 more` (`total` items in all). */
export function moreList(shown: readonly string[], total: number, sep = ', '): string {
  const rest = total - shown.length;
  return rest > 0 ? `${shown.join(sep)}${shown.length ? sep : ''}+${rest} more` : shown.join(sep);
}

/** Track RF59: a place's coordinates in a line (`20216 91 -488`, `1.5 64 -3.5`): a cut never falls inside one. */
const COORDS = /-?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?/g;

/**
 * `text` at most `max` long, cut after a whole word, or a whole list item (`, ` or `; `) when that loses little more,
 * with `...` and every bracket the cut left open closed: `ended #3 !farm done (harvested 120 wheat, kept 16 bread, 32
 * wheat_seeds)` at 52 is `ended #3 !farm done (harvested 120 wheat, kept...)`, never `... 120 whea`. Text that fits
 * comes back as it is. `size` measures a candidate: characters by default, cutTo passes UTF-8 bytes. A text with no
 * space in the room is cut inside its first word, never between the two halves of a surrogate pair.
 */
export function cutWords(text: string, max: number, size: (s: string) => number = (s) => s.length): string {
  if (size(text) <= max) return text;
  if (max < 3) return '';
  const fits = (head: string): string | undefined => {
    const out = `${head}...${openBrackets(head)}`;
    return size(out) <= max ? out : undefined;
  };
  // a cut ends on a whole word: no separator, space or lone opening bracket before the "..."
  const trimmed = (end: number): string => text.slice(0, end).replace(/[\s,;:([{-]+$/, '');
  // Track RF59 (Realm check 55): never inside a place's coordinates (`x y z`): the quiet chat said `I am shut in at
  // 20216 91...`; the cut goes before the place
  const places = [...text.matchAll(COORDS)].map((m) => [m.index, m.index + m[0].length] as const);
  const inPlace = (end: number): boolean => places.some(([a, b]) => end > a && end < b);
  let word: { end: number; out: string } | undefined;
  for (let end = Math.min(text.length, max); end > 0; end--) {
    if (!/\s/.test(text[end] ?? ' ')) continue; // `end` must be followed by a space (or be the end)
    if (inPlace(end)) continue;
    const head = trimmed(end);
    if (!head) continue;
    const out = fits(head);
    if (out) {
      word = { end: head.length, out };
      break;
    }
  }
  if (word) {
    // a whole list item when the last one ends near: `kept 16 bread...` rather than `kept 16 bread, 32...`
    for (let end = word.end; end > 0 && word.end - end <= LIST_SLACK; end--) {
      if ((text[end] === ',' || text[end] === ';') && text[end + 1] === ' ') {
        const head = trimmed(end);
        const out = head ? fits(head) : undefined;
        if (out) return out;
        break;
      }
    }
    return word.out;
  }
  // one word longer than the room: cut inside it
  let end = Math.min(text.length, max - 3);
  for (; end > 0; end--) {
    const c = text.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) continue; // never half a surrogate pair
    const out = fits(text.slice(0, end));
    if (out) return out;
  }
  return '...';
}

/**
 * Track RF52 (Realm check 48: `!get silk_touch_pickaxe`'s `made one` line 151 bytes, `!get diamond_pickaxe`'s end 130):
 * a job's end line in the game chat at most this long (bytes), as the farm's (skills/farm/farmer.ts FARM_CHAT_BYTES); the
 * whole line goes to the panel and the log (`endLines`).
 */
export const CHAT_END_BYTES = 80;

/** Track RF54: a count said again before a failure's reason (`got 0 of 1 emerald_ore`, `0/1`). */
const COUNT_PART = /^(?:(?:got|made|took|mined|placed) )?\d[\d ]*(?: of |\/)\d[\d ]*(?: [\w:+-]+)?$/;
/** Track RF54: a measure before a bracket's cause (`7.5 blocks from the goal's cell ...`, `uses gained 0`). */
const MEASURE_PART = /^(?:\d|[a-z ]{1,24} \d+$)/;
/** Track RF54: the words a failure's reason in brackets follows (`failed (unreachable)`, `nothing mended (...)`). */
const BEFORE_REASON = /\b(?:failed|refused(?: it| them)?|unreachable|stopped short|gave up|timed out|lost|nothing \w+|made (?:no [\w:]+|0))$/;
/** Track RF54: a one-word job's reason token, its words in the bracket after it (`goto: timeout (...)`, `come: no_progress (...)`). */
const TOKEN_REASON = /^[a-z]+: (?:unreachable|timeout|timed_out|corrected|blacklisted|blocked|stuck|no_progress|not_found|refused_player|gate_crowded|failed)$/;
/** Track RF54: a head that says nothing was done (`nothing mended in 2 s`, `get obsidian: 0/2 got`, `made no chest`, `not built`). */
const NOTHING_DONE = /\bnothing \w+ed\b|\bmade no\b|\bgot nothing\b|\bnot built\b|: (?:got )?0(?: of |\/)\d/;
/** Track RF54: a `; ` part that lists what is kept or done rather than why (`kept 16 cobblestone, ...`). */
const NO_WHY = /^(?:kept|keeping|took|left|carried|picked|\d)/;

/** `text` split at each `sep` outside brackets (`a (b: c): d` at `: ` is `a (b: c)`, `d`). */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(from, i));
      from = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** Where the bracket opened at `open` closes (its index), or the text's length when it never does. */
function closeOf(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return text.length;
}

/** `text` without its brackets (`0/2 got (0 made, 0 dug) in 30 s` -> `0/2 got in 30 s`). */
function unbracketed(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith(' (', i)) i = closeOf(text, i + 1);
    else out += text[i];
  }
  return out;
}

/**
 * `a` then `b` (joined by `sep`) in `max`: whole; else the longer one cut at its end while the other keeps its words
 * (the other at most half the room); else undefined.
 */
function pairIn(a: string, sep: string, b: string, max: number): string | undefined {
  const whole = `${a}${sep}${b}`;
  if (wireSize(whole) <= max) return whole;
  const room = (x: string): number => max - wireSize(x) - wireSize(sep);
  if (wireSize(a) <= max / 2) return `${a}${sep}${cutWords(b, room(a), wireSize)}`;
  if (wireSize(b) <= max / 2) return `${cutWords(a, room(b), wireSize)}${sep}${b}`;
  return undefined;
}

/** The first ` (` after `from` that follows a failure's words (BEFORE_REASON), or -1. */
function reasonBracket(text: string, from: number): number {
  for (let i = text.indexOf(' (', from); i >= 0; i = text.indexOf(' (', i + 1)) if (BEFORE_REASON.test(text.slice(0, i)) || TOKEN_REASON.test(text.slice(0, i))) return i;
  return -1;
}

function hasReasonBracket(text: string, from: number): boolean {
  return reasonBracket(text, from) >= 0;
}

/** The bracket's words without the measures before its cause (`uses gained 0: nothing came out` -> `nothing came out`). */
function causeOf(inner: string): string {
  const parts = splitTop(inner, ': ');
  while (parts.length > 1 && MEASURE_PART.test(parts[0]!)) parts.shift();
  return parts.join(': ');
}

/**
 * Track RF54 rule 2: `text` with its reason in brackets after the failure's words (reasonBracket after `from`) kept:
 * whole; else the cause alone in the bracket (causeOf); else the cause cut at its end, or the words before it cut; else
 * the cause's own reason in brackets (`crafting 1 enchanting_table made 0 (no table)` -> `no table`); else undefined.
 */
function bracketShort(text: string, from: number, max: number): string | undefined {
  const i = reasonBracket(text, from);
  if (i < 0) return undefined;
  const before = text.slice(0, i);
  const inner = text.slice(i + 2, closeOf(text, i + 1));
  const cause = causeOf(inner);
  for (const c of [`${before} (${inner})`, `${before} (${cause})`]) if (wireSize(c) <= max) return c;
  if (wireSize(before) <= max / 2) return `${before} (${cutWords(cause, max - wireSize(before) - 3, wireSize)})`;
  let deep = cause;
  for (let j = reasonBracket(deep, 0); j >= 0 && wireSize(deep) + 3 > max / 2; j = reasonBracket(deep, 0)) deep = causeOf(deep.slice(j + 2, closeOf(deep, j + 1)));
  if (wireSize(deep) + 3 <= max / 2) return `${cutWords(before, max - wireSize(deep) - 3, wireSize)} (${deep})`;
  return undefined;
}

/**
 * Track RF54 (Realm check 50: `mine emerald_ore: failed: got 0 of 1 emerald_ore: the emerald_ore I know near...`, the
 * why `inside the protected area round home` only in the panel): the chat's form of a failed or refused end line keeps
 * its reason first, by three rules, the first that applies.
 * 1. The state said after the job's name (`<job>: failed: ...`, `<job> failed: ...`, `<job>: refused: ...`, as
 *    tasks/job-alerts.ts endLine and the mine's): what only says again what the head says goes before the reason, a
 *    count (`got 0 of 1 emerald_ore`) and the job's subject named again (`the emerald_ore I know near is left alone`),
 *    then the `; ` tail, then the reason's end is cut.
 * 2. A reason in brackets after the failure's words (`the walk leg to 343 58 -53 failed (unreachable), and ...`,
 *    `nothing mended (uses gained 0: nothing came out of the furnace yet)`): that bracket is kept, whole, else without
 *    the measures before its cause (`uses gained 0`), cut at its end, or the words before it cut.
 * 3. A head that says nothing was done (`mend: nothing mended in 2 s`, `get obsidian: 0/2 got (...) in 30 s`), or a
 *    `; failed: ` part: the head (its brackets dropped when short of room) and that next part, the why.
 * Any other line: undefined (chatShort's other forms).
 */
export function failShort(full: string, max = CHAT_END_BYTES): string | undefined {
  const fits = (s: string): boolean => wireSize(s) <= max;
  const st = /^([^:]+?)(: | )(failed|refused): /.exec(full);
  if (st) {
    const name = st[1]!;
    const [main = '', ...extra] = splitTop(full.slice(st[0].length), '; ');
    const all = splitTop(main, ': ');
    const parts = all.some((p) => !COUNT_PART.test(p)) ? all.filter((p) => !COUNT_PART.test(p)) : all;
    const subject = name.split(' ').slice(1).join(' ');
    let reason = parts;
    while (subject && reason.length > 1 && restates(reason[0]!, subject)) reason = reason.slice(1);
    const lead = `${name}${st[2]}${st[3]}: `;
    const tail = extra.length ? `; ${extra.join('; ')}` : '';
    for (const c of [`${lead}${parts.join(': ')}${tail}`, `${lead}${parts.join(': ')}`, `${lead}${reason.join(': ')}`]) if (fits(c)) return c;
    const said = `${lead}${reason.join(': ')}`;
    return (hasReasonBracket(said, lead.length - 2) ? bracketShort(said, lead.length - 2, max) : undefined) ?? cutWords(said, max, wireSize);
  }
  const at = full.indexOf(': ');
  const [main = '', ...rest] = splitTop(full, '; ');
  if (at > 0 && hasReasonBracket(main, at)) return bracketShort(main, at, max);
  const why = rest.find((p) => p.startsWith('failed: ')) ?? (NOTHING_DONE.test(main) ? rest.find((p) => !NO_WHY.test(p)) : undefined);
  if (why === undefined) return undefined;
  for (const head of [main, unbracketed(main)]) {
    const c = `${head}; ${why}`;
    if (fits(c)) return c;
  }
  return pairIn(unbracketed(main), '; ', why, max);
}

/** Track RF54: `part` names the job's subject again (`the emerald_ore I know near is left alone`, `the 3 iron_ore ...`). */
function restates(part: string, subject: string): boolean {
  return part.startsWith(`the ${subject} `) || new RegExp(`^the \\d+ ${subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `).test(part);
}

/**
 * Track RF52: the game chat's form of a job's end line: the whole line when it fits CHAT_END_BYTES; else `short` (the
 * job's own short words; Track RF54: cut at their end when they do not fit); else, for a failed or refused line, its
 * reason first (Track RF54 `failShort`); else the line up to its first `; ` or, failing that, its first ` (` when that
 * fits and keeps more than the job's name (`get diamond_pickaxe: done in 7 s, 1 step`, `get stone_sword: done in 0 s,
 * 4 steps`); else the line cut after a whole word.
 */
export function chatShort(full: string, short?: string, max = CHAT_END_BYTES): string {
  if (wireSize(full) <= max) return full;
  if (short !== undefined) return wireSize(short) <= max ? short : cutWords(short, max, wireSize); // (Track RF54: the job's own words win, cut at their end)
  const fail = failShort(full, max);
  if (fail !== undefined) return fail;
  const name = full.indexOf(': ');
  for (const mark of ['; ', ' (']) {
    const i = full.indexOf(mark);
    if (i > name + 2 && wireSize(full.slice(0, i)) <= max) return full.slice(0, i);
  }
  return cutWords(full, max, wireSize);
}

/**
 * Track RF52: the lines that carry a job's end: one when it fits the chat (`full` at `tag`), else the whole line at the
 * verbose level first (the panel and the log; a console command's game copy too) and the chat's short form at `tag`.
 */
export function endLines(full: string, short?: string): { full?: string; chat: string } {
  const chat = chatShort(full, short);
  return chat === full ? { chat } : { full, chat };
}

/** `styled` when it fits the wire limit, else the plain fallback cut to fit (the server would drop a longer one). */
export function fitWire(styled: string, fallback: string): string {
  if (wireSize(styled) <= MAX_WIRE) return styled;
  const plain = strip(fallback);
  return cutTo(plain, MAX_WIRE);
}

// ---- Doc: a multi-line answer ----------------------------------------------------------------------

/** A value in a pairs table: `key value`, the value in a tone (default: by what it looks like). */
export interface Pair {
  key: string;
  value: string;
  tone?: Tone;
}

/** The tone a bare value gets: on green, off gray, a number gold, anything else none. */
export function valueTone(v: string): Tone | undefined {
  if (v === 'on' || v === 'true') return 'ok';
  if (v === 'off' || v === 'false' || v === 'none') return 'dim';
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return 'num';
  return undefined;
}

interface Section {
  heading?: string;
  headingPlain?: string;
  lines: string[];
}

/**
 * A structured answer that prints as a few multi-line messages: a title, sections with a heading each,
 * lines under them, a footer note. Build it, then `messages()`. It packs sections into messages of at
 * most `max` characters, never splits a line, and when a section runs over to the next message it
 * repeats the heading there with `(cont.)`, so no message is a headless blob.
 *
 * A Doc with a title is framed: every message opens with a rule that carries the title and, when the answer
 * needs several messages, the page (`=== settings 2/4 ===`), and the last message ends with a plain rule. A
 * Doc without a title (a small answer) has no frame.
 *
 *   const d = new Doc({ color: true, lines: true });
 *   d.title('settings', '64 settings');
 *   d.section('safety');
 *   d.pairs([{ key: 'fleeHealth', value: '12' }]);
 *   d.note('!set <key> explains one');
 *   for (const m of d.messages()) reply(m);
 *
 * Prefer `chat.layout(plain, build)`, which makes the Doc with the live modes and falls back to `plain`.
 */
export class Doc {
  readonly mode: StyleMode;
  private readonly max: number;
  private readonly width: number;
  private readonly frame: boolean;
  private titleText: string | undefined;
  private metaText: string | undefined;
  private readonly sections: Section[] = [{ lines: [] }];
  private footer: string | undefined;

  constructor(mode: StyleMode, o: { max?: number; width?: number; frame?: boolean } = {}) {
    this.mode = mode;
    this.max = Math.min(o.max ?? (mode.tellraw ? DOC_TELLRAW : DOC_MESSAGE), MAX_WIRE);
    this.width = o.width ?? 46;
    this.frame = o.frame ?? true;
  }

  /** How much of the message budget `s` uses: its size in bytes, or on the tellraw route its size as the JSON string counts it. */
  private size(s: string): number {
    if (!this.mode.tellraw) return wireSize(s);
    let n = wireSize(s);
    for (const c of s) if (c === '\n' || c === '"' || c === '\\') n++;
    return n;
  }

  private p(tone: Tone, text: string): string {
    return paint(tone, text, this.mode.color);
  }

  /** Text with its commands and numbers coloured (colour off: unchanged). */
  private rich(text: string, base?: Tone): string {
    if (!this.mode.color) return text;
    const body = paintSpans(text, false, base);
    return base ? `${CODE[base]}${body}${RESET}` : body;
  }

  /**
   * The block's title: it goes into the rule that frames every message (with the page when there are several),
   * and `meta` (gray context: a count, a mode) is the first line of the first message.
   */
  title(text: string, meta?: string): this {
    this.titleText = strip(text);
    this.metaText = meta ? strip(meta) : undefined;
    return this;
  }

  /** A rule line `===== label =====` of RULE_WIDTH characters; no label: a plain rule. The label is the title, then the page. */
  private rule(page?: string): string {
    const parts: { plain: string; shown: string }[] = [];
    if (this.titleText) parts.push({ plain: this.titleText, shown: this.p('head', this.titleText) });
    if (page) parts.push({ plain: page, shown: this.p('dim', page) });
    if (parts.length === 0) return this.p('dim', '='.repeat(RULE_WIDTH));
    const plain = parts.map((x) => x.plain).join(' ');
    const shown = parts.map((x) => x.shown).join(' ');
    const bars = Math.max(6, RULE_WIDTH - plain.length - 2); // the label never makes the rule shorter than RULE_WIDTH, only longer
    const left = Math.floor(bars / 2);
    return `${this.p('dim', '='.repeat(left))} ${shown} ${this.p('dim', '='.repeat(bars - left))}`;
  }

  /** A new section with a heading line; the lines added next belong to it. */
  section(name: string, meta?: string): this {
    this.sections.push({
      heading: this.p('sub', strip(name)) + (meta ? ` ${this.p('dim', strip(meta))}` : ''),
      headingPlain: strip(name),
      lines: [],
    });
    return this;
  }

  private add(line: string): this {
    this.sections[this.sections.length - 1]!.lines.push(line);
    return this;
  }

  // Every method below strips codes from the text it is given: a name a player chose (a waypoint, a box,
  // a setting value) cannot inject colour or break the layout.

  /** `!come  come to you`: a command and what it does (commands and numbers in the text are coloured). */
  item(command: string, text = ''): this {
    return this.add(`${this.p('cmd', strip(command))}${text ? `  ${this.rich(strip(text))}` : ''}`);
  }

  /** One free line; `!commands` and numbers in it are coloured. */
  line(text: string): this {
    return this.add(this.rich(strip(text)));
  }

  /** One gray line (context: where a thing belongs, a unit, a caveat). */
  dim(text: string): this {
    return this.add(this.p('dim', strip(text)));
  }

  /** One line wholly in a tone (`d.tone('bad', 'no path to the mine')`). Use it when YOU know the meaning; the words are not guessed. */
  tone(tone: Tone, text: string): this {
    return this.add(this.p(tone, strip(text)));
  }

  /** Tokens (names, commands) side by side, wrapped to the block's width. */
  tokens(items: readonly string[], tone: Tone = 'cmd'): this {
    return this.wrap(items.map((t) => ({ plain: strip(t), shown: this.p(tone, strip(t)) })), ' ');
  }

  /**
   * `key value  key value` pairs wrapped to the block's width; the value's tone by what it is (valueTone). On the
   * tellraw route (`mode.tellraw`) every pair is a line of its own.
   */
  pairs(entries: readonly Pair[]): this {
    const parts = entries.map((e) => {
      const value = strip(e.value);
      const tone = e.tone ?? valueTone(value);
      return { plain: `${strip(e.key)} ${value}`, shown: `${strip(e.key)} ${tone ? this.p(tone, value) : value}` };
    });
    if (this.mode.tellraw) {
      for (const part of parts) this.add(part.shown);
      return this;
    }
    return this.wrap(parts, '  ');
  }

  private wrap(parts: readonly { plain: string; shown: string }[], sep: string): this {
    let plainLen = 0;
    let line = '';
    for (const part of parts) {
      if (line && plainLen + sep.length + part.plain.length > this.width) {
        this.add(line);
        line = '';
        plainLen = 0;
      }
      line += (line ? sep : '') + part.shown;
      plainLen += (plainLen ? sep.length : 0) + part.plain.length;
    }
    return line ? this.add(line) : this;
  }

  /** The footer: gray, last, with the commands in it coloured. */
  note(text: string): this {
    this.footer = this.rich(strip(text), 'dim');
    return this;
  }

  /**
   * The finished messages (each at most `max` characters, codes included; on the tellraw route as the JSON counts
   * them); at least one. A titled Doc is framed (see the class comment), and its pages are numbered when there
   * are several.
   */
  messages(): string[] {
    const framed = this.frame && this.titleText !== undefined;
    if (!framed) {
      const lead = this.titleText !== undefined ? [this.p('head', this.titleText) + (this.metaText ? ` ${this.p('dim', this.metaText)}` : '')] : [];
      return this.pack(lead, this.max);
    }
    const lead = this.metaText ? [this.p('dim', this.metaText)] : [];
    const nl = this.size('\n');
    const topCost = this.size(this.rule('99/99')) + nl; // the longest page label
    const bottom = this.p('dim', '='.repeat(RULE_WIDTH));
    const bottomCost = this.size(bottom) + nl;
    let budget = this.max - topCost;
    let pages = this.pack(lead, budget);
    if (this.size(pages[pages.length - 1]!) + bottomCost > budget) {
      budget -= bottomCost; // the closing rule does not fit under the last page: leave room for it everywhere
      pages = this.pack(lead, budget);
    }
    return pages.map((body, i) => {
      const label = pages.length > 1 ? `${i + 1}/${pages.length}` : undefined;
      return `${this.rule(label)}\n${body}${i === pages.length - 1 ? `\n${bottom}` : ''}`;
    });
  }

  /** `lead` lines, then the sections, packed into messages of at most `budget` (see `size`). */
  private pack(lead: readonly string[], budget: number): string[] {
    const out: string[] = [];
    let cur: string[] = [];
    let curLen = 0;
    const nl = this.size('\n');
    const push = (): void => {
      if (cur.length) out.push(cur.join('\n'));
      cur = [];
      curLen = 0;
    };
    const room = (line: string): boolean => curLen + (cur.length ? nl : 0) + this.size(line) <= budget;
    const put = (line: string): void => {
      const l = this.size(line) > budget ? cutTo(strip(line), budget) : line;
      if (!room(l)) push();
      curLen += (cur.length ? nl : 0) + this.size(l);
      cur.push(l);
    };
    for (const l of lead) put(l);
    for (const sec of this.sections) {
      if (sec.heading === undefined && sec.lines.length === 0) continue;
      if (sec.heading !== undefined) {
        // a heading is never left at the end of a message with a line or two: a small section (up to half a
        // message) stays whole, a big one starts only where its first KEEP_WITH_HEADING lines fit under it
        const whole = [sec.heading, ...sec.lines].join('\n');
        const keep = this.size(whole) <= budget / 2 ? whole : [sec.heading, ...sec.lines.slice(0, KEEP_WITH_HEADING)].join('\n');
        if (sec.lines.length && !room(keep)) push();
        put(sec.heading);
      }
      sec.lines.forEach((l, i) => {
        if (i > 0 && !room(l) && sec.heading !== undefined) {
          push();
          put(`${this.p('sub', sec.headingPlain ?? '')} ${this.p('dim', '(cont.)')}`);
        }
        put(l);
      });
    }
    if (this.footer) put(this.footer);
    push();
    return out.length ? out : [''];
  }
}
