// 보스 패턴 범위 편집·분석 (SPEC 모듈 E '범위 편집과 분석', 2026-12-01 추가).
// 정지 화면에서 손잡이를 끌어 모양별 값을 바꾸고, 바닥 자리마다 '피할 수 있나'를 계산한다.
// 순수 함수만 있고 React·Dexie를 import하지 않는다. 좌표는 sim.ts와 같다(x 오른쪽, y 바닥에서 위로).
import type { Boss, Pattern } from '../../db/types';
import { patternPressure, withMark, type PatternWarning, type PressureSettings, type PressureTerms } from './pressure';
import {
  ARC_Y,
  BOSS_H,
  BOSS_W,
  DT,
  MUZZLE_Y,
  THRUST_Y,
  bulletAngles,
  lifetimeMs,
  makeContext,
  num,
  overlaps,
  patternHazards,
  playerRect,
  snapshotFor,
  spotChecker,
  str,
  type Shape,
  type SimContext,
  type Snapshot,
  type SpotCheck,
  type SpotChecker,
} from './sim';

type BossLike = Pick<Boss, 'arena' | 'player'>;
export type Point = { x: number; y: number };

const round5 = (v: number) => Math.round(v / 5) * 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const deg = (rad: number) => (rad * 180) / Math.PI;
const rad = (d: number) => (d * Math.PI) / 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** 편집 화면의 기준: 보스는 제자리, 플레이어 더미는 dummyX(몸 가운데)에 서 있다 */
export function rangeScene(p: Pattern, boss: BossLike, dummyX: number): { ctx: SimContext; snap: Snapshot; dummyX: number } {
  const ctx = makeContext(boss, [p], { kind: 'pattern', patternId: p.id }, 1);
  const x = clamp(dummyX, boss.player.width / 2, boss.arena.width - boss.player.width / 2);
  return { ctx, snap: snapshotFor({ index: 0, patternId: p.id, start: 0, end: 1 }, { x, y: 0 }, ctx), dummyX: x };
}

// ───────────── 그리기용 범위 ─────────────

export type BulletPath = { x1: number; y1: number; x2: number; y2: number; r: number };
export type RangeDrawing = { zones: Shape[]; paths: BulletPath[]; dashEndX?: number };

/** 탄이 아레나를 벗어나는 점까지 */
function pathToEdge(x: number, y: number, a: number, ctx: SimContext): Point {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const ts = [c > 1e-9 ? (ctx.arena.width - x) / c : c < -1e-9 ? -x / c : Infinity, s > 1e-9 ? (ctx.arena.height - y) / s : s < -1e-9 ? -y / s : Infinity];
  const t = Math.max(0, Math.min(...ts));
  return { x: x + c * t, y: y + s * t };
}

/** 정지 화면에 그릴 판정 범위: 탄막은 탄이 지나는 길, 나머지는 공격 범위 전체(돌진은 지나가는 길 전체) */
export function rangeDrawing(p: Pattern, ctx: SimContext, snap: Snapshot): RangeDrawing {
  const bx = ctx.bossHomeX;
  if (p.shape === 'projectile') {
    const r = num(p, 'radius', 8);
    return { zones: [], paths: bulletAngles(p, snap).map((a) => ({ x1: bx, y1: MUZZLE_Y, ...(({ x, y }) => ({ x2: x, y2: y }))(pathToEdge(bx, MUZZLE_Y, a, ctx)), r })) };
  }
  // 전조 순간의 윤곽 = 공격 범위 전체 (돌진은 지나가는 길 전체)
  const zones = patternHazards(p, snap, 0, ctx).map((h) => h.shape);
  return { zones, paths: [], dashEndX: p.shape === 'dash' ? bx + num(p, 'distance', 300) * snap.facing : undefined };
}

// ───────────── 손잡이 ─────────────

export type HandleKey = 'length' | 'width' | 'radius' | 'angle' | 'size' | 'distance' | 'dashWidth' | 'direction' | 'spread';
export type RangeHandle = { key: HandleKey; x: number; y: number; label: string };
type Params = Pattern['params'];

const HANDLE_REACH = 130;

/** 모양별 손잡이 위치 */
export function rangeHandles(p: Pattern, ctx: SimContext, snap: Snapshot): RangeHandle[] {
  const f = snap.facing;
  const bx = ctx.bossHomeX;
  switch (p.shape) {
    case 'thrust': {
      const front = bx + (f * BOSS_W) / 2;
      const len = num(p, 'length', 220);
      const w = num(p, 'width', 40);
      return [
        { key: 'length', x: front + f * len, y: THRUST_Y, label: '찌르기 길이' },
        { key: 'width', x: front + (f * len) / 2, y: THRUST_Y + w / 2, label: '찌르기 폭' },
      ];
    }
    case 'arc': {
      const dir = str(p, 'direction', 'player') === 'player' ? f : -1;
      const mid = dir > 0 ? 0 : Math.PI;
      const r = num(p, 'radius', 140);
      const edge = mid + dir * rad(num(p, 'angleDeg', 120) / 2); // 위쪽 가장자리
      return [
        { key: 'radius', x: bx + dir * r, y: ARC_Y, label: '휘두르기 반지름' },
        { key: 'angle', x: bx + Math.cos(edge) * r, y: ARC_Y + Math.sin(edge) * r, label: '휘두르기 각도' },
      ];
    }
    case 'area': {
      const size = num(p, 'size', 160);
      const cx = str(p, 'at', 'player') === 'player' ? snap.targetX : bx;
      if (str(p, 'form', 'rect') === 'circle') return [{ key: 'size', x: cx + (size / 2) * Math.SQRT1_2, y: (size / 2) * Math.SQRT1_2, label: '범위 크기' }];
      return [{ key: 'size', x: cx + size / 2, y: size * 0.8, label: '범위 크기' }];
    }
    case 'dash': {
      const end = bx + num(p, 'distance', 300) * f;
      const w = num(p, 'width', BOSS_W);
      return [
        { key: 'distance', x: end, y: BOSS_H / 2, label: '돌진 거리' },
        { key: 'dashWidth', x: end + (f * w) / 2, y: BOSS_H, label: '돌진 폭' },
      ];
    }
    case 'projectile': {
      const aim = str(p, 'aim', 'player');
      const count = Math.max(0, Math.floor(num(p, 'count', 1)));
      const fixed = rad(num(p, 'angleDeg', 180));
      const spread = rad(num(p, 'spreadDeg', 0));
      const at = (a: number): Point => ({ x: bx + Math.cos(a) * HANDLE_REACH, y: MUZZLE_Y + Math.sin(a) * HANDLE_REACH });
      const out: RangeHandle[] = [];
      if (aim !== 'player') out.push({ key: 'direction', ...at(fixed), label: '탄막 방향' });
      if (count > 1) out.push({ key: 'spread', ...at(aim === 'spiral' ? fixed + spread : (aim === 'player' ? snap.aim : fixed) + spread / 2), label: '탄막 퍼짐' });
      return out;
    }
  }
}

/** 손잡이 하나를 pt로 끌었을 때의 새 모양별 값 (길이는 5px, 각도는 5° 단위) */
export function dragHandle(p: Pattern, key: HandleKey, pt: Point, ctx: SimContext, snap: Snapshot): Params {
  const f = snap.facing;
  const bx = ctx.bossHomeX;
  const next: Params = { ...p.params };
  switch (key) {
    case 'length':
      next.length = Math.max(10, round5(f * (pt.x - (bx + (f * BOSS_W) / 2))));
      break;
    case 'width':
      next.width = Math.max(5, round5(2 * Math.abs(pt.y - THRUST_Y)));
      break;
    case 'radius':
      next.radius = Math.max(10, round5(Math.hypot(pt.x - bx, pt.y - ARC_Y)));
      break;
    case 'angle': {
      const dir = str(p, 'direction', 'player') === 'player' ? f : -1;
      const mid = dir > 0 ? 0 : Math.PI;
      next.angleDeg = clamp(round5(2 * deg(angleDiff(Math.atan2(pt.y - ARC_Y, pt.x - bx), mid))), 10, 360);
      break;
    }
    case 'size': {
      const cx = str(p, 'at', 'player') === 'player' ? snap.targetX : bx;
      const size = str(p, 'form', 'rect') === 'circle' ? 2 * Math.hypot(pt.x - cx, Math.max(0, pt.y)) : Math.max(2 * Math.abs(pt.x - cx), Math.max(0, pt.y) / 0.8);
      next.size = Math.max(10, round5(size));
      break;
    }
    case 'distance':
      next.distance = Math.max(0, round5(f * (pt.x - bx)));
      break;
    case 'dashWidth':
      next.width = Math.max(10, round5(2 * Math.abs(pt.x - (bx + num(p, 'distance', 300) * f))));
      break;
    case 'direction':
      next.angleDeg = norm360(round5(deg(Math.atan2(pt.y - MUZZLE_Y, pt.x - bx))));
      break;
    case 'spread': {
      const a = Math.atan2(pt.y - MUZZLE_Y, pt.x - bx);
      const aim = str(p, 'aim', 'player');
      if (aim === 'spiral') next.spreadDeg = norm360(round5(deg(a) - num(p, 'angleDeg', 180)));
      else next.spreadDeg = clamp(round5(2 * deg(angleDiff(a, aim === 'player' ? snap.aim : rad(num(p, 'angleDeg', 180))))), 0, 360);
      break;
    }
  }
  return next;
}

/** 빈 곳을 끌어 그리기: 범위 끝이 pt로 온다. 손잡이가 정하는 값 가운데 '크기'에 해당하는 것을 바꾼다 */
export function drawTo(p: Pattern, pt: Point, ctx: SimContext, snap: Snapshot): Params {
  switch (p.shape) {
    case 'thrust':
      return { ...dragHandle(p, 'length', pt, ctx, snap), width: dragHandle(p, 'width', pt, ctx, snap).width };
    case 'arc':
      return dragHandle(p, 'radius', pt, ctx, snap);
    case 'area':
      return dragHandle(p, 'size', pt, ctx, snap);
    case 'dash':
      return dragHandle(p, 'distance', pt, ctx, snap);
    case 'projectile':
      if (str(p, 'aim', 'player') !== 'player') return dragHandle(p, 'direction', pt, ctx, snap);
      return Math.floor(num(p, 'count', 1)) > 1 ? dragHandle(p, 'spread', pt, ctx, snap) : { ...p.params };
  }
}

// ───────────── 분석 ─────────────

/** 자리 하나의 결과 한 단어: 닿지 않음 / 걸어서 피함 / 회피·점프로만 / 못 피함 */
export type SpotKind = 'safe' | 'walk' | 'other' | 'none';
export const spotKind = (c: SpotCheck): SpotKind => (!c.hitWhenStill ? 'safe' : c.walk ? 'walk' : c.dodge || c.jump ? 'other' : 'none');
export const SPOT_LABELS: Record<SpotKind, string> = { safe: '닿지 않음', walk: '걸어서 피함', other: '회피·점프로만', none: '못 피함' };

export type RangeSpot = SpotCheck & { x: number; kind: SpotKind };
/** x는 플레이어 몸 가운데. 띠를 그릴 때는 x ± stepPx/2 */
export type Span = { x1: number; x2: number };
export type RangeBounds = { x1: number; x2: number; y1: number; y2: number };

/** 바닥 전체를 훑은 결과 (더미 자리와 무관 — 무거운 계산) */
export type RangeScan = {
  stepPx: number;
  spots: RangeSpot[];
  /** 가만히 있으면 맞는 자리 비율 (0~100) */
  hitPct: number;
  /** 못 피하는 자리 비율 (0~100) */
  unavoidablePct: number;
  unavoidable: Span[];
  /** 의도한 대응(회피·점프)으로 못 피하는 자리 (닿는 자리 가운데). 대응이 회피·점프가 아니면 빈 목록 */
  counterFails: Span[];
  /** 닿는 자리 모두 걸어서 피하려면 필요한 최소 전조(ms). undefined = 닿는 자리 없음, null = 전조를 늘려도 걸어서 못 피하는 자리가 있음 */
  walkNeedMs: number | null | undefined;
};

/** 더미 한 자리의 결과 (가벼운 계산) */
export type DummySpot = RangeSpot & { walkNeedMs: number | null | undefined };

export type RangeAnalysis = RangeScan & {
  /** 더미 자리 기준 공격 판정의 바깥 테두리 (아레나 안으로 자름). 닿는 곳이 없으면 null */
  bounds: RangeBounds | null;
  dummy: DummySpot;
  terms: PressureTerms;
  pressure: number;
};

export type ScanOptions = { stepPx?: number; maxTelegraphMs?: number };
export type RangeOptions = ScanOptions & { dummyX: number; settings?: Partial<PressureSettings> };

/** 연속한 자리를 구간으로 묶는다 */
function spans(spots: RangeSpot[], step: number, pred: (s: RangeSpot) => boolean): Span[] {
  const out: Span[] = [];
  for (const s of spots) {
    if (!pred(s)) continue;
    const last = out[out.length - 1];
    if (last && s.x - last.x2 <= step + 1e-6) last.x2 = s.x;
    else out.push({ x1: s.x, x2: s.x });
  }
  return out;
}

/** 공격 판정 도형의 바깥 테두리 */
function shapeBox(s: Shape): RangeBounds | null {
  switch (s.kind) {
    case 'rect':
      return { x1: s.x, x2: s.x + s.w, y1: s.y, y2: s.y + s.h };
    case 'circle':
      return { x1: s.cx - s.r, x2: s.cx + s.r, y1: s.cy - s.r, y2: s.cy + s.r };
    case 'sector': {
      const xs = [s.cx];
      const ys = [s.cy];
      const n = 24;
      for (let i = 0; i <= n; i++) {
        const a = s.mid - s.half + (2 * s.half * i) / n;
        xs.push(s.cx + Math.cos(a) * s.r);
        ys.push(s.cy + Math.sin(a) * s.r);
      }
      return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
    }
    case 'line':
      return null;
  }
}

/** 더미 자리 기준으로 공격 시간 동안 판정이 닿는 바깥 테두리 */
export function activeBounds(p: Pattern, boss: BossLike, dummyX: number): RangeBounds | null {
  const { ctx, snap } = rangeScene(p, boss, dummyX);
  const end = p.shape === 'projectile' ? lifetimeMs(p, ctx) : p.telegraphMs + p.activeMs;
  let b: RangeBounds | null = null;
  for (let t = p.telegraphMs; t <= end; t += DT) {
    for (const h of patternHazards(p, snap, t, ctx)) {
      if (h.phase !== 'active') continue;
      const box = shapeBox(h.shape);
      if (!box) continue;
      b = b ? { x1: Math.min(b.x1, box.x1), x2: Math.max(b.x2, box.x2), y1: Math.min(b.y1, box.y1), y2: Math.max(b.y2, box.y2) } : box;
    }
  }
  if (!b) return null;
  const W = boss.arena.width;
  const H = boss.arena.height;
  const out = { x1: clamp(b.x1, 0, W), x2: clamp(b.x2, 0, W), y1: clamp(b.y1, 0, H), y2: clamp(b.y2, 0, H) };
  return out.x2 > out.x1 && out.y2 > out.y1 ? out : null;
}

/** 전조 0일 때의 판정으로 '걸어서 피하는 데 필요한 전조'를 찾는다 (x는 가만히 있으면 맞는 자리) */
function needFrom(sc0: SpotChecker, speed: number, x: number, maxMs: number): number | null {
  const { x0, times, active } = sc0.frames(x);
  const ok = (T: number) =>
    ([-1, 1] as const).some((d) =>
      times.every((t, i) => {
        const shapes = active[i];
        if (!shapes.length) return true;
        const body = playerRect({ x: sc0.clampX(x0 + (d * speed * (t + T)) / 1000), y: 0 }, sc0.ctx);
        return !shapes.some((sh) => overlaps(sh, body));
      }),
    );
  if (ok(0)) return 0;
  if (!ok(maxMs)) return null;
  let lo = 0; // 못 피함
  let hi = maxMs; // 피함
  while (hi - lo > 10) {
    const mid = Math.round((lo + hi) / 20) * 10;
    if (mid <= lo || mid >= hi) break;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * x에 서 있을 때 걸어서 피하려면 필요한 최소 전조(ms, 10ms 단위).
 * 가만히 있어도 안 맞으면 undefined, maxMs까지 늘려도 못 피하면 null.
 * 전조를 T만큼 늘리면 공격 판정이 T만큼 늦게 나올 뿐이므로, 전조 0일 때의 판정을 한 번 만들고 걷는 거리만 T만큼 더해 본다.
 */
export function walkNeedMs(p: Pattern, boss: BossLike, x: number, maxMs = 5000): number | null | undefined {
  if (!spotChecker(p, boss).hit(x)) return undefined;
  return needFrom(spotChecker({ ...p, telegraphMs: 0 }, boss), boss.player.speed, x, maxMs);
}

/** 바닥 자리마다(stepPx 간격) 피할 수 있나, 못 피하는 구간, 의도한 대응으로 못 피하는 구간, 필요한 전조 */
export function scanRange(p: Pattern, boss: BossLike, opts: ScanOptions = {}): RangeScan {
  const step = Math.max(4, opts.stepPx ?? 16);
  const maxMs = opts.maxTelegraphMs ?? 5000;
  const sc = spotChecker(p, boss);
  const half = boss.player.width / 2;
  const xs: number[] = [];
  for (let x = half; x <= boss.arena.width - half + 1e-6; x += step) xs.push(x);
  const spots: RangeSpot[] = xs.map((x) => {
    const c = sc.check(x);
    return { ...c, x, kind: spotKind(c) };
  });
  const hit = spots.filter((s) => s.hitWhenStill);
  const pct = (n: number) => (spots.length ? (100 * n) / spots.length : 0);

  // 닿는 자리마다 필요한 전조 → 가장 큰 값 (하나라도 못 피하면 null)
  const sc0 = spotChecker({ ...p, telegraphMs: 0 }, boss);
  let need: number | null | undefined;
  for (const s of hit) {
    const n = needFrom(sc0, boss.player.speed, s.x, maxMs);
    if (n === null) {
      need = null;
      break;
    }
    need = Math.max(need ?? 0, n);
  }

  const want = p.counter === '점프' ? 'jump' : p.counter === '회피' ? 'dodge' : null;
  return {
    stepPx: step,
    spots,
    hitPct: pct(hit.length),
    unavoidablePct: pct(spots.filter((s) => s.kind === 'none').length),
    unavoidable: spans(spots, step, (s) => s.kind === 'none'),
    counterFails: want ? spans(spots, step, (s) => s.hitWhenStill && !s[want]) : [],
    walkNeedMs: need,
  };
}

/** 더미가 선 한 자리: 가만히 / 걸어서 / 회피 / 점프와 걸어서 피하는 데 필요한 전조 */
export function inspectSpot(p: Pattern, boss: BossLike, x: number, maxMs = 5000): DummySpot {
  const sc = spotChecker(p, boss);
  const x0 = sc.clampX(x);
  const c = sc.check(x0);
  return { ...c, x: x0, kind: spotKind(c), walkNeedMs: c.hitWhenStill ? needFrom(spotChecker({ ...p, telegraphMs: 0 }, boss), boss.player.speed, x0, maxMs) : undefined };
}

/** 범위 분석 한 번에: 바닥 전체 + 더미 자리 + 판정 테두리 + 이 패턴의 압박도 */
export function analyzeRange(p: Pattern, boss: BossLike, opts: RangeOptions): RangeAnalysis {
  const press = patternPressure(p, boss.player.maxHp, opts.settings);
  return {
    ...scanRange(p, boss, opts),
    bounds: activeBounds(p, boss, opts.dummyX),
    dummy: inspectSpot(p, boss, opts.dummyX, opts.maxTelegraphMs),
    terms: press.terms,
    pressure: press.pressure,
  };
}

// ───────────── 글로 쓰기 ─────────────

/** 플레이어 몸 가운데 x 구간을 '보스 앞 a~bpx' / '보스 뒤 a~bpx'로. 보스 몸과 겹치는 자리는 0px */
export function describeSpan(span: Span, ctx: SimContext): string {
  const half = ctx.player.width / 2;
  const front = ctx.bossHomeX - BOSS_W / 2;
  const back = ctx.bossHomeX + BOSS_W / 2;
  const gapFront = (x: number) => Math.max(0, Math.round(front - (x + half)));
  const gapBack = (x: number) => Math.max(0, Math.round(x - half - back));
  const parts: string[] = [];
  const range = (a: number, b: number) => (a === b ? `${a}px` : `${Math.min(a, b)}~${Math.max(a, b)}px`);
  if (span.x1 < ctx.bossHomeX) parts.push(`보스 앞 ${range(gapFront(Math.min(span.x2, ctx.bossHomeX)), gapFront(span.x1))}`);
  if (span.x2 >= ctx.bossHomeX) parts.push(`보스 뒤 ${range(gapBack(Math.max(span.x1, ctx.bossHomeX)), gapBack(span.x2))}`);
  return parts.join(', ');
}

/** 판정이 닿는 가로 범위 [x1, x2]를 보스 몸 기준 거리로: '보스 앞 0~220px', '보스 몸', '보스 뒤 …' */
export function describeExtent(x1: number, x2: number, ctx: SimContext): string {
  const front = ctx.bossHomeX - BOSS_W / 2;
  const back = ctx.bossHomeX + BOSS_W / 2;
  const r = Math.round;
  const parts: string[] = [];
  if (x1 < front) parts.push(`보스 앞 ${r(Math.max(0, front - Math.min(x2, front)))}~${r(front - x1)}px`);
  if (x2 > front && x1 < back) parts.push('보스 몸');
  if (x2 > back) parts.push(`보스 뒤 ${r(Math.max(0, x1 - back))}~${r(x2 - back)}px`);
  return parts.join(' · ');
}

/** 범위 분석에서 나오는 경고 (못 피하는 자리, 의도한 대응으로 못 피하는 자리) */
export function rangeWarnings(p: Pattern, a: Pick<RangeScan, 'unavoidable' | 'unavoidablePct' | 'counterFails'>, ctx: SimContext): PatternWarning[] {
  const out: PatternWarning[] = [];
  if (a.unavoidable.length)
    out.push(withMark(p, { patternId: p.id, kind: 'unavoidable', message: `못 피하는 자리가 있어요: ${a.unavoidable.map((s) => describeSpan(s, ctx)).join(' · ')} (바닥의 ${Math.round(a.unavoidablePct)}%)` }));
  if (a.counterFails.length)
    out.push(withMark(p, { patternId: p.id, kind: 'counter', message: `의도한 대응(${p.counter})으로 못 피하는 자리가 있어요: ${a.counterFails.map((s) => describeSpan(s, ctx)).join(' · ')}` }));
  return out;
}
