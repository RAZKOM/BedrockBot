// Skills interface.
import type { ContainerView, ItemStack, Vec3 } from '../world/types.ts';
import type { DigOptions, DigResult } from './dig/digger.ts';
import type { Goal } from './nav/goals.ts';
import type { PathNode } from './nav/astar.ts';

export type { Goal, DigOptions, DigResult };

export type SkillResult =
  | {
      ok: true;
      /** arrived, with something to say (the goal's cell is a top no move goes onto: where the walk stopped). */
      note?: string;
      /**
       * the walk stood next to a goal cell nobody stands in, within its reach (navigator.ts NEXT_TO_REACH): why the cell
       * cannot be stood on. A note without it: the walk only got near (decision 0150 addendum: partly done).
       */
      nextTo?: string;
    }
  | {
      ok: false;
      reason: 'unreachable' | 'timeout' | 'corrected' | 'interrupted' | 'no_tool' | (string & {});
      /** why, in words (a refused long fall). an `unreachable` goto with `explain`: its cause in words. */
      note?: string;
      /** nav/reach.ts: an `unreachable` goto's cause class: `world`, `rule:<rule>[+<rule>]`, `unloaded`, `budget`. */
      cause?: string;
      /**
       * Track RF58: an `unreachable` goto that never left its start because the start is shut in: every search was
       * exhaustive and found at most SHUT_NODES places to stand (navigator.ts shutNodes), none of them a way out. The
       * number of places the body can walk to from where it stands (1: no move from the start at all).
       */
      shut?: number;
      /**
       * Track RF61 (Realm check 57): the start is shut in by a closed iron door no walk from inside opens (nav/reach.ts
       * startDoorBar): the door's words (`the iron door at x y z opens only from the other side`), said by every job
       * from that start in place of `no way out without digging` (nav/shut.ts shutWords).
       */
      shutDoor?: string;
    };

export interface GotoOptions {
  /**
   * Track RF4: the caller tries again another way (a pillar, a staircase) when this goto finds none: its `unreachable
   * without a segment` line is a step of the log (info), not a WARN. Default false.
   */
  retried?: boolean;
  /** Give up with 'timeout' after this many ticks. Default 6000 (5 min). */
  timeoutTicks?: number;
  /** Re-plan from the corrected position after a server correction. Default true. */
  replanOnCorrection?: boolean;
  /** Sprint on long straight runs. Default true. */
  sprint?: boolean;
  /** jump while sprinting on straight level runs (follower.ts sprintJumpOk; the flight on foot's `sprintJump` rule). Default false. */
  sprintJump?: boolean;
  /** Plan dig-through moves (needs the navigator's `dig` action). Default false. */
  allowBreak?: boolean;
  /** Plan pillar-up moves (needs the `place` action and throwaway blocks). Default false. */
  allowPlace?: boolean;
  /**
   * decision 0136: `false`: this goto never digs a way, whatever the navigator's `digWay` says (neither the
   * dig way's natural blocks nor the dig-out of a body shut in). For a builder's walks: the blocks of its own build may
   * be stone, dirt or leaves, which the dig way takes for terrain. Default: the navigator's rule.
   */
  digWay?: boolean;
  /**
   * decision 0127, docs/dev/pathfinding.md "A near walk has a bound": the walk is worth at most this many blocks
   * of flat walking (its way's cost; a climb, a dig or a detour counts at its price). The search is bounded to it, so a
   * goal it does not reach within it ends `unreachable` in a few ticks instead of searches of the whole loaded world
   * until the timeout. For walks to something near that is not worth a long way round: a pickup, a stand cell by a
   * tree. Default none.
   */
  maxWay?: number;
  /**
   * Track RF28 (Realm check 28: three `!light` walks of 99 to 193 blocks to spots 8 to 30 blocks off, each plan after a
   * partial one from where the last left the body): the walk ends `timeout` once the body has walked this many blocks
   * (the report's distance), however its plans went. `timeoutTicks` is a budget without progress and `maxWay` bounds
   * each plan from where the body is, so neither bounds the walk itself. Default none.
   */
  maxWalk?: number;
  /**
   * Track RF29 (Realm check 29: a `!light` walk to a tower top walked 110 blocks in 20 s, 4 plans, and ended on the
   * tower's floor 15 blocks under the spot): a plan that does not reach the goal and ends more than this many blocks
   * under the goal's block ends the walk `unreachable` at once. For a walk into reach of a block up high (a torch's
   * spot): the nearest the search gets is a floor under it. Default none.
   */
  partialUnder?: number;
  /**
   * decision 0079 addendum (Track M12), docs/dev/pathfinding.md "A walk that takes no fall that hurts": `false`: this goto
   * never takes a fall that costs health (fall/policy.ts noHurtFalls: the fall rules as a hostile near closes them), and
   * holds for no fall to open. The flight on foot from mobs (PveRules.fleeNoFall). Default: the fall rules as they are.
   */
  hurtFalls?: boolean;
  /** Close doors and gates the goto opened, once through. Default false. */
  closeDoors?: boolean;
  /**
   * Track RF29 (skills/food/gate.ts): a pen's gate that stays crowded through the wait (Navigator.gateGuard, with
   * closeDoors) is opened anyway instead of ending the walk `gate_crowded`: leavePen's last try (the bot is not shut in
   * a pen). Default false.
   */
  gateForce?: boolean;
  /**
   * Track RF29 follow-up: an urgent walk (the flee, the creeper rise, the walk to heal at home, a fight's step back or
   * to cover). A pen's gate on its way opens at once, with no wait for the animals at it; it is still closed behind and
   * an animal out is still said. Default false.
   */
  urgent?: boolean;
  /**
   * Track RF32: ticks the walk waits at a crowded pen gate before it ends `gate_crowded` (default GATE_WAIT, 100). A pen
   * job that can step over the fence asks 0: no wait, the step at once (RC32: two 5 s waits before each step in).
   */
  gateWait?: number;
  /** close a trapdoor (hatch) the goto opened in a floor or ceiling, once the body is clear of it. Default true. */
  closeTrapdoors?: boolean;
  /**
   * No fall or jump onto farmland at all (PathOptions.farmlandNoDrops: the farmer, a terraced field; Track RF37: before,
   * a price, and a last resort that took one terrace down). Default false: Track RF38, such a landing is priced
   * (FARMLAND_DROP_COST, out of the bound) and taken only with no other way within that much more.
   */
  avoidFarmlandDrops?: boolean;
  /**
   * Track RF40: a drop move steps off its ledge slowly (FollowerOptions.creepDrops: at most DROP_CREEP a tick off the
   * edge), so the body lands in the cell planned. The farm's step down a terrace sets it: at walking pace the body flew
   * 0.81 past the point it left the ledge and touched down 1.11 past the edge, in the cell beyond the landing. Default
   * false.
   */
  creepDrops?: boolean;
  /**
   * nav/reach.ts: before it ends `unreachable`, ask why (a few searches with the owner's rules lifted) and
   * say it: SkillResult `cause` and `note`. The `!goto` command sets it. Default false.
   */
  explain?: boolean;
  /**
   * docs/dev/pathfinding.md "A block goal nobody stands in": a `block` goal whose cell cannot be stood on (inside a
   * built block or a fence, no head room, open air up to 5 over a floor) ends `ok` next to it (under it for the air),
   * with a `note` saying so, instead of `unreachable`. Only for walks whose caller only wants to get there (`!goto`, its
   * waypoints, the `!test goto` series through it); a caller that acts on being in the cell (a pickup in a hole, a
   * tunnel's next step) leaves it off. Default false.
   */
  beside?: boolean;
  /**
   * With `beside`: a natural block in the goal's cell, or where the head goes, is dug out when the walk may dig
   * (allowBreak or the dig way) and the body stands in the cell (default true). False: the walk ends next to it like any
   * block. `!goto` sets it false: a cell asked for is a place, not a dig order (`!mine` digs), so a waypoint on sand or an
   * ore ends next to it, as one inside placed bricks does.
   */
  besideDig?: boolean;
  /**
   * docs/dev/pathfinding.md "A walk keeps to its way": a whole walk found just before by a plan of the same
   * kind (the landing probe's path from the cell a flight landed on): the goto walks it from the node the body stands on
   * instead of planning, and keeps to it. Not walked when the body stands on none of its first nodes (and is not within
   * a few blocks of one to rejoin it) or a node of it is no longer standable: the goto plans as before. Default none.
   */
  way?: readonly PathNode[];
  /**
   * the walk is taken up again after something else had the body (GotoProcess's resume after the guard): the
   * way the interrupted goto to the same goal was walking is walked on, as a handed `way`. Default false.
   */
  resume?: boolean;
}

export interface Skills {
  lookAt(p: Vec3): Promise<void>;
  goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>; // A* + physics-driven input
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>; // start/continue/predict/stop inside player_auth_input
  collect(radius: number, timeoutTicks: number): Promise<SkillResult>; // walk over item entities
  openContainer(p: Vec3): Promise<ContainerView>;
  deposit(view: ContainerView, filter: (i: ItemStack) => boolean): Promise<SkillResult>; // item_stack_request moves
  cancel(): void;
}
