// Health and food in words (chat/vitals.ts, docs/survival.md "Health and food in words"): the rounding, each word at
// its threshold, and every place that shows the two bars (`!health`, `!status`, the panel's state and Now strip) saying
// the same numbers and words.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Chat } from '../../../src/chat/chat.ts';
import { registerHardeningCommands, statusNowLines } from '../../../src/chat/commands.ts';
import { FOOD_HUNGRY, foodWordOf, HEALTH_CRITICAL, HEALTH_HURT, healthWordOf, roundFood, roundHealth, vitalsOf } from '../../../src/chat/vitals.ts';
import { renderPanelPage } from '../../../src/health/panel/page.ts';
import { buildPanelState } from '../../../src/health/panel/state.ts';
import { runPage } from '../health/panel-dom.ts';
import { fullSource, fullState } from '../health/panel-fixtures.ts';
import { silentLogger } from '../../../src/log.ts';
import { setup as connSetup } from '../connection-fakes.ts';

describe('the rounding', () => {
  it('health to one decimal, never 0 for a live body; food to whole points; both within 0..20', () => {
    expect(roundHealth(0.558391)).toBe(0.6);
    expect(roundHealth(13.96)).toBe(14);
    expect(roundHealth(6.04)).toBe(6);
    expect(roundHealth(19.25)).toBe(19.3);
    expect(roundHealth(0.01)).toBe(0.1);
    expect(roundHealth(0)).toBe(0);
    expect(roundHealth(-1)).toBe(0);
    expect(roundHealth(24)).toBe(20);
    expect(roundFood(0)).toBe(0);
    expect(roundFood(5.6)).toBe(6);
    expect(roundFood(21)).toBe(20);
  });
});

describe('each word', () => {
  it('health: dead at 0, critical at 6 or less, hurt under 14, healthy from 14 (the shown number decides)', () => {
    expect(HEALTH_CRITICAL).toBe(6);
    expect(HEALTH_HURT).toBe(14);
    expect(healthWordOf(0)).toBe('dead');
    expect(healthWordOf(0.1)).toBe('critical');
    expect(healthWordOf(6)).toBe('critical');
    expect(healthWordOf(6.1)).toBe('hurt');
    expect(healthWordOf(13.9)).toBe('hurt');
    expect(healthWordOf(14)).toBe('healthy');
    expect(healthWordOf(20)).toBe('healthy');
    // the word follows the number as shown: 6.04 shows 6, so critical; 13.96 shows 14, so healthy
    expect(vitalsOf({ health: 6.04 }).healthWord).toBe('critical');
    expect(vitalsOf({ health: 13.96 }).healthWord).toBe('healthy');
  });

  it('food: starving at 0, hungry at 6 or less, fed above', () => {
    expect(FOOD_HUNGRY).toBe(6);
    expect(foodWordOf(0)).toBe('starving');
    expect(foodWordOf(1)).toBe('hungry');
    expect(foodWordOf(6)).toBe('hungry');
    expect(foodWordOf(7)).toBe('fed');
    expect(foodWordOf(20)).toBe('fed');
  });

  it('the line and the words: the Realm case, a fine bot, nothing to eat only when hungry, dead, unknown', () => {
    expect(vitalsOf({ health: 0.558391, food: 0, canEat: false })).toEqual({
      health: 0.6,
      food: 0,
      healthWord: 'critical',
      foodWord: 'starving',
      noFood: true,
      words: 'critical, starving, nothing to eat',
      line: 'health 0.6 of 20 (critical), food 0 of 20 (starving, nothing to eat)',
    });
    expect(vitalsOf({ health: 20, food: 20, canEat: false })).toMatchObject({ words: 'healthy', line: 'health 20 of 20 (healthy), food 20 of 20 (fed)', noFood: false });
    expect(vitalsOf({ health: 9.5, food: 4, canEat: true })).toMatchObject({ words: 'hurt, hungry', line: 'health 9.5 of 20 (hurt), food 4 of 20 (hungry)' });
    expect(vitalsOf({ health: 5, food: 0, dead: true })).toMatchObject({ health: 0, healthWord: 'dead', words: 'dead', line: 'health 0 of 20 (dead)' });
    expect(vitalsOf({ health: null, food: undefined })).toMatchObject({ health: null, food: null, words: 'unknown', line: 'health unknown' });
    expect(vitalsOf({ health: 18 })).toMatchObject({ line: 'health 18 of 20 (healthy)', foodWord: null });
  });
});

/** `!health` as the game says it. */
function healthReply(h: { health: number | null; food?: number; dead?: boolean; canEat?: boolean }): string {
  const chat = new Chat(connSetup().conn, { log: silentLogger });
  const said: string[] = [];
  vi.spyOn(chat, 'say').mockImplementation((m) => {
    said.push(m);
    return true;
  });
  registerHardeningCommands(chat, { health: () => ({ health: h.health, food: h.food, deaths: 0, dead: h.dead ?? false, canEat: h.canEat }), position: () => undefined });
  chat.handle({ type: 'announcement', source: 'Server', message: '[Server] !health', body: '!health', xuid: '', truth: false });
  return said[0]!;
}

describe('!health says the truth', () => {
  it('the Realm case: rounded, critical and starving, nothing to eat; never "healthy"', () => {
    const r = healthReply({ health: 0.558391, food: 0, canEat: false });
    expect(r).toBe('health 0.6 of 20 (critical), food 0 of 20 (starving, nothing to eat); deaths 0');
    expect(r).not.toMatch(/healthy/);
  });

  it('a fine bot, a hurt one, a dead one', () => {
    expect(healthReply({ health: 20, food: 20 })).toBe('health 20 of 20 (healthy), food 20 of 20 (fed); deaths 0');
    expect(healthReply({ health: 11.25, food: 5, canEat: true })).toBe('health 11.3 of 20 (hurt), food 5 of 20 (hungry); deaths 0');
    expect(healthReply({ health: 0, food: 3, dead: true })).toBe('health 0 of 20 (dead); deaths 0');
  });
});

describe('every place agrees', () => {
  const cases: [number, number][] = [[0.558391, 0], [3.04, 12], [6.04, 6], [6.06, 7], [13.96, 18], [9.95, 1], [20, 20]];

  it('!health, !status, the panel state and the Now strip show the same number and the same word', () => {
    for (const [health, food] of cases) {
      const v = vitalsOf({ health, food });
      const tag = `${health}/${food}`;
      // !health
      expect(healthReply({ health, food }), tag).toContain(`health ${v.health} of 20 (${v.healthWord})`);
      expect(healthReply({ health, food }), tag).toContain(`food ${v.food} of 20 (${v.foodWord}`);
      // !status: says the bars only when hurt or hungry, in the same words
      const status = statusNowLines({ health, food })[1]!;
      if (v.healthWord === 'healthy') expect(status, tag).not.toContain('health');
      else expect(status, tag).toContain(`health ${v.health} of 20 (${v.healthWord})`);
      if (v.foodWord === 'fed') expect(status, tag).not.toContain('food');
      else expect(status, tag).toContain(`food ${v.food} of 20 (${v.foodWord})`);
      // the panel's state
      const s = buildPanelState(fullSource({ vitals: () => ({ health, food }) }), 1761753600000);
      expect(s.self, tag).toMatchObject({ health: v.health, food: v.food, healthWord: v.healthWord, foodWord: v.foodWord });
      // the Now strip: the number as shown, red exactly when critical / hungry or worse
      const h = runPage(renderPanelPage(s), { stream: true });
      expect(h.els.get('v-health')!.textContent, tag).toBe(String(v.health));
      expect(h.els.get('v-food')!.textContent, tag).toBe(String(v.food));
      const red = (id: string): boolean => h.els.get(id)!.closest('.vital')!.classList.contains('low');
      expect(red('v-health'), tag).toBe(v.healthWord === 'critical');
      expect(red('v-food'), tag).toBe(v.foodWord === 'hungry' || v.foodWord === 'starving');
    }
  });

  it('!status says `nothing to eat` exactly as !health does (the same vitalsOf call with canEat)', () => {
    // the Realm 2026-12-01: !health `food 0 of 20 (starving, nothing to eat)`, !status only `food 0 of 20 (starving)`
    expect(statusNowLines({ health: 3.3, food: 0, canEat: false })[1]).toBe('health 3.3 of 20 (critical), food 0 of 20 (starving, nothing to eat); !status all: details');
    expect(healthReply({ health: 3.3, food: 0, canEat: false })).toContain('food 0 of 20 (starving, nothing to eat)');
    expect(statusNowLines({ health: 20, food: 4, canEat: true })[1]).toBe('food 4 of 20 (hungry); !status all: details');
    expect(statusNowLines({ health: 20, food: 4 })[1]).toBe('food 4 of 20 (hungry); !status all: details'); // not known: never said
    expect(statusNowLines({ health: 20, food: 20, canEat: false })[1]).toBe('!status all: details'); // fed: nothing to say
    const nav = readFileSync(new URL('../../../src/chat/commands-nav.ts', import.meta.url), 'utf8');
    expect(nav).toMatch(/canEat: \(\) => canEatNow\(mob\.world\.inventory\.slots, mob\.world\.self\.health, mob\.world\.self\.food\)/);
  });

  it('the panel state of a dead bot says dead', () => {
    expect(fullState({ vitals: () => ({ health: 0, food: 4, dead: true }) }).self).toMatchObject({ health: 0, healthWord: 'dead', foodWord: null });
  });
});
