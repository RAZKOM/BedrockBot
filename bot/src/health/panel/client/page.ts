// What the page's modules share (decision 0061): the helpers, the last state, the banner view and the
// late-bound actions (send, toast, the menu), one object per page built by main.ts start().
import type { Ui } from './dom.ts';
import type { LinkView, MenuAction } from './menu.ts';
import type { PanelStateLite } from '../shared.ts';
import type { PreviewReq } from './preview.ts';

export type Lite = PanelStateLite;

export interface Page {
  ui: Ui;
  /** The state the page shows (the embedded one, then each poll's or the stream's). */
  last: Lite;
  /** The banner of the last render (decides what the menus and the command box may send). */
  link: LinkView;
  /** Send one chat command (POST /api/cmd); pop = toast the reply. */
  send(cmd: string, pop?: boolean): Promise<string>;
  /**
   * Track DG7: send one chat command and say whether it reached the bot (`ok`: the bot ran it and these are its lines;
   * false: refused here, by the server or by the bot's roles, with why). The command bar's replies show it as send's do.
   */
  run(cmd: string): Promise<{ ok: boolean; text: string }>;
  toast(t: string): void;
  /** Decision 0156: show the preview of an action (Run now, Add to queue or Cancel); a command that only answers runs at once. */
  preview(r: PreviewReq): void;
  openMenu(key: string, title: string, actions: MenuAction[], x: number, y: number, local?: (a: MenuAction) => void): void;
  closeMenu(): void;
  /** The key of the open menu (null when closed). */
  menuKey(): string | null;
  /** The banner (link.ts), re-applied by a failed poll too. */
  applyLink(v: LinkView): void;
  /** Ask for the state again soon (after a command): a poll in 300 ms, nothing while the stream pushes. */
  refreshSoon(): void;
  /** Listen to another stream topic (docs/panel.md "Add a topic"; transport.ts `on`); call it in a card's setup. */
  listen(topic: string, fn: (data: string, id: string) => void): void;
  /** Decision 0161: stop listening to a topic (the map's positions while the map is hidden). */
  unlisten(topic: string): void;
  /** Decision 0062: the page streams now (topics arrive); false = it polls, so a topic's data needs its own fallback. */
  streaming(): boolean;
}
