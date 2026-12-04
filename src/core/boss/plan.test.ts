import { describe, expect, it } from 'vitest';
import type { Pattern, PatternShape, PlayerControl } from '../../db/types';
import {
  BOSS_W,
  DT,
  NO_INPUT,
  PATTERN_SHAPES_FOR_TEST,
  escapeSearch,
  initState,
  makeContext,
  movableSpan,
  newBossDefaults,
  newPattern,
  newPhase,
  replayHits,
  runEscape,
  runSim,
  scanRange,
  spotChecker,
  type SimInput,
} from './testkit';

const boss = newBossDefaults(); // 아레나 960, 보스 x=800, 플레이어 32×56·속도 280
const pat = (shape: PatternShape, extra: Partial<Pattern> = {}, params: Record<string, number | string> = {}): Pattern => {
  const p = newPattern(`p-${shape}`, shape);
  return { ...p, ...extra, params: { ...p.params, ...params } };
};
const ctl = (c: Partial<PlayerControl>): PlayerControl => ({ minX: 0, maxX: 960, startX: 160, bossBlocks: false, walk: true, jump: true, dodge: true, ...c });
const idle = (p: Pattern) => makeContext({ ...boss, control: ctl({}) }, [p], { kind: 'pattern', patternId: p.id });
const R: SimInput = { ...NO_INPUT, right: true };
const L: SimInput = { ...NO_INPUT, left: true };

describe('조작 범위', () => {
  it('왼쪽·오른쪽 끝 밖으로는 못 간다', () => {
    const p = pat('thrust');
    const ctx = makeContext({ ...boss, control: ctl({ minX: 100, maxX: 500, startX: 300 }) }, [p], { kind: 'pattern', patternId: p.id });
    expect(movableSpan(ctx)).toEqual({ lo: 116, hi: 484 });
    expect(runSim(ctx, 120, () => R).player.x).toBe(484);
    expect(runSim(ctx, 120, () => L).player.x).toBe(116);
    // 시작 자리도 범위 안으로
    expect(makeContext({ ...boss, control: ctl({ minX: 400, maxX: 600, startX: 0 }) }, [p], { kind: 'pattern', patternId: p.id }).playerStartX).toBe(416);
  });

  it('보스 몸이 막으면 보스를 지나가지 못한다 (통과면 지나감)', () => {
    const p = pat('thrust');
    const blocked = makeContext({ ...boss, control: ctl({ bossBlocks: true }) }, [p], { kind: 'pattern', patternId: p.id });
    expect(runSim(blocked, 240, () => R).player.x).toBe(800 - BOSS_W / 2 - 16);
    expect(runSim(idle(p), 240, () => R).player.x).toBe(944);
    // 구르기로도 못 지나감
    const near = makeContext({ ...boss, control: ctl({ bossBlocks: true, startX: 700 }) }, [p], { kind: 'pattern', patternId: p.id });
    expect(runSim(near, 30, (i) => (i === 0 ? { ...R, dodge: true } : R)).player.x).toBe(752);
  });

  it('끈 조작은 눌러도 안 된다', () => {
    const p = pat('thrust');
    const none = makeContext({ ...boss, control: ctl({ walk: false, jump: false, dodge: false }) }, [p], { kind: 'pattern', patternId: p.id });
    const s = runSim(none, 30, (i) => (i === 0 ? { left: true, right: false, jump: true, dodge: true } : L));
    expect(s.player).toMatchObject({ x: 160, y: 0, jumpStart: null, dodgeStart: null });
    // 걷기만 끄면 구르기 방향은 고를 수 있다
    const dodgeOnly = makeContext({ ...boss, control: ctl({ walk: false }) }, [p], { kind: 'pattern', patternId: p.id });
    expect(runSim(dodgeOnly, 30, (i) => (i === 0 ? { ...L, dodge: true } : L)).player.x).toBeCloseTo(20, 0); // 160 − 140
  });

  it('피할 수 있나 검사와 바닥 띠도 조작 범위를 따른다', () => {
    // 보스 바로 앞: 휘두르기(반지름 140). 보스 뒤로 구르면 피하지만, 보스 몸이 막으면 못 감
    const arc = pat('arc', { telegraphMs: 100 });
    const free = spotChecker(arc, { ...boss, control: ctl({}) }).check(800 - 32 - 16 - 4);
    const blocked = spotChecker(arc, { ...boss, control: ctl({ bossBlocks: true }) }).check(800 - 32 - 16 - 4);
    expect(free.dodge).toBe(true);
    expect(blocked.dodge).toBe(false);
    // 점프·회피·걷기를 끄면 그 대응은 ✗
    const off = spotChecker(pat('thrust'), { ...boss, control: ctl({ walk: false, jump: false, dodge: false }) }).check(700);
    expect(off).toEqual({ hitWhenStill: true, walk: false, dodge: false, jump: false });
    // 바닥 띠는 조작 범위 안만
    const s = scanRange(pat('thrust'), { ...boss, control: ctl({ minX: 200, maxX: 600 }) });
    expect(s.spots[0].x).toBe(216);
    expect(s.spots[s.spots.length - 1].x).toBeLessThanOrEqual(584);
    // 보스 몸이 막으면 보스 몸 자리는 빠진다
    expect(scanRange(pat('thrust'), { ...boss, control: ctl({ bossBlocks: true }) }).spots.some((x) => Math.abs(x.x - 800) < 48)).toBe(false);
  });
});

describe('보스 전체 재생', () => {
  it('페이즈 순서대로 phaseMs씩 이어 붙인다', () => {
    const a = { ...newPhase('a', 1), name: '분노', patterns: [pat('thrust', { id: 'pa' })], sequence: [{ patternId: 'pa', weight: 1 }] };
    const b = { ...newPhase('b', 0), name: '부정', patterns: [pat('arc', { id: 'pb' })], sequence: [{ patternId: 'pb', weight: 1 }] };
    const ctx = makeContext(boss, [], { kind: 'boss', phases: [a, b], phaseMs: 5000 });
    expect(ctx.phases).toEqual([
      { id: 'b', name: '부정', start: 0, end: 5000 },
      { id: 'a', name: '분노', start: 5000, end: 10000 },
    ]);
    expect(ctx.slots.filter((s) => s.start < 5000).every((s) => s.patternId === 'pb')).toBe(true);
    expect(ctx.slots.filter((s) => s.start >= 5000).every((s) => s.patternId === 'pa')).toBe(true);
    expect(ctx.slots.every((s, i) => s.index === i && (i === 0 || s.start >= ctx.slots[i - 1].start))).toBe(true);
    expect(ctx.patterns.has('pa') && ctx.patterns.has('pb')).toBe(true);
    // 끝까지 돌아간다
    const end = runSim(ctx, Math.round(10000 / DT));
    expect(end.t).toBeGreaterThan(9990);
  });
});

describe('회피 가능성 확인', () => {
  const phase = () => {
    const ph = { ...newPhase('ph', 0), patterns: PATTERN_SHAPES_FOR_TEST.map((s, i) => ({ ...newPattern(`p${i}`, s) })) };
    return { ...ph, sequence: ph.patterns.map((p) => ({ patternId: p.id, weight: 1 })) };
  };

  it('기본 다섯 모양 페이즈 10초: 피하는 조작을 찾고, 그대로 재생하면 한 번도 안 맞는다', () => {
    const ph = phase();
    const ctx = makeContext(boss, ph.patterns, { kind: 'phase', phase: ph });
    const r = runEscape(ctx, { durationMs: 10000 });
    expect(r.ok).toBe(true);
    expect(r.reachedMs).toBe(10000);
    expect(r.inputs.length).toBeGreaterThanOrEqual(Math.floor(10000 / DT) - 3);
    expect(replayHits(ctx, r.inputs)).toBe(0);
    // 가만히 있으면 맞는다
    expect(runSim(ctx, r.inputs.length).player.hits).toBeGreaterThan(0);
    // 바닥 띠: 판단 간격마다 한 줄
    expect(r.band.length).toBe(Math.ceil(10000 / r.stepMs));
  });

  it('아레나 전체를 덮고 점프보다 높고 무적보다 길면 못 피한다 → 그 순간과 패턴', () => {
    const wall = pat('area', { id: 'wall', telegraphMs: 400, activeMs: 1000 }, { at: 'boss', size: 3000 });
    const ctx = idle(wall);
    const r = runEscape(ctx, { durationMs: 3000 });
    expect(r.ok).toBe(false);
    expect(r.stuck?.patternIds).toContain('wall');
    // 공격이 시작하고 무적(200ms)이 다 끝날 즈음 막힌다
    expect(r.stuck!.t).toBeGreaterThanOrEqual(400);
    expect(r.stuck!.t).toBeLessThan(400 + 1000);
    expect(replayHits(ctx, r.inputs)).toBe(0); // 버틴 데까지는 안 맞음
  });

  it('조작 범위를 좁히면 못 피하게 될 수 있다 (걷기만, 보스 몸 막힘)', () => {
    const ph = phase();
    const all = runEscape(makeContext(boss, ph.patterns, { kind: 'phase', phase: ph }), { durationMs: 10000 });
    const walkOnly = runEscape(makeContext({ ...boss, control: ctl({ jump: false, dodge: false, bossBlocks: true }) }, ph.patterns, { kind: 'phase', phase: ph }), { durationMs: 10000 });
    expect(all.ok).toBe(true);
    expect(walkOnly.ok).toBe(false);
    expect(walkOnly.reachedMs).toBeLessThan(10000);
  });

  it('진행률을 알려 주며 나눠 돌릴 수 있고, 결과는 한 번에 돌린 것과 같다', () => {
    const ph = phase();
    const ctx = makeContext(boss, ph.patterns, { kind: 'phase', phase: ph });
    const g = escapeSearch(ctx, { durationMs: 3000 });
    const progress: number[] = [];
    let r = g.next();
    while (!r.done) {
      progress.push(r.value);
      r = g.next();
    }
    expect(progress.length).toBeGreaterThan(3);
    expect(progress.every((v, i) => i === 0 || v > progress[i - 1])).toBe(true);
    expect(r.value.inputs).toEqual(runEscape(ctx, { durationMs: 3000 }).inputs);
    expect(initState(ctx).player.x).toBe(160);
  });
});
