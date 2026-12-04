// 보스 패턴 범위 편집·분석 (SPEC 모듈 E '범위 편집과 분석', 2026-12-01 추가).
// 정지 화면에서 손잡이를 끌어 모양별 값을 바꾸고, 바닥 자리마다 '피할 수 있나'를 계산한다.
// 순수 함수만 있고 React·Dexie를 import하지 않는다. 좌표는 sim.ts와 같다(x 오른쪽, y 바닥에서 위로).
import type { Boss, Bullet, Pattern, RangePiece } from '../../db/types';
import { DEFAULT_PARAMS, patternPressure, withMark, type PatternWarning, type PressureSettings, type PressureTerms } from './pressure';
import {
  ARC_Y,
  BOSS_H,
  BOSS_W,
  DT,
  MUZZLE_Y,
  THRUST_Y,
  bulletAngles,
  bulletPath,
  lastDirection,
  pieceAnchor,
  pieceRect,
  lifetimeMs,
  makeContext,
  movableSpan,
  num,
  hazardHits,
  patternHazards,
  playerRect,
  snapshotFor,
  spotChecker,
  str,
  type Rect,
  type Shape,
  type SimContext,
  type Snapshot,
  type SpotCheck,
  type SpotChecker,
} from './sim';

type BossLike = Pick<Boss, 'arena' | 'player' | 'control'>;
export type Point = { x: number; y: number };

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

/** 탄 한 발이 지나가는 길 (아레나 좌표, 발사 위치부터 아레나 끝까지). index: 탄 번호 */
export type BulletPath = { pts: Point[]; r: number; index: number };
export type PieceDrawing = { id: string; rect: Rect };
/** zones: 기본 판정(돌진은 지나가는 길 전체), extras: 더한 상자, cuts: 빈 칸 */
export type RangeDrawing = { zones: Shape[]; extras: PieceDrawing[]; cuts: PieceDrawing[]; paths: BulletPath[]; dashEndX?: number };

/** 탄이 아레나를 벗어나는 점까지 */
function pathToEdge(x: number, y: number, a: number, ctx: SimContext): Point {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const ts = [c > 1e-9 ? (ctx.arena.width - x) / c : c < -1e-9 ? -x / c : Infinity, s > 1e-9 ? (ctx.arena.height - y) / s : s < -1e-9 ? -y / s : Infinity];
  const t = Math.max(0, Math.min(...ts));
  return { x: x + c * t, y: y + s * t };
}

/** 탄 한 발의 길을 아레나 끝까지 늘인다 (마지막 점이 아레나 밖이면 거기까지) */
function extendToEdge(pts: Point[], ctx: SimContext): Point[] {
  const end = pts[pts.length - 1];
  const dir = lastDirection(pts);
  const inside = end.x >= 0 && end.x <= ctx.arena.width && end.y >= 0 && end.y <= ctx.arena.height;
  if (!dir || !inside) return pts;
  return [...pts, pathToEdge(end.x, end.y, Math.atan2(dir.y, dir.x), ctx)];
}

/** 정지 화면에 그릴 판정 범위: 탄막은 탄이 지나는 길, 나머지는 공격 범위 전체(돌진은 지나가는 길 전체)와 더한 상자·빈 칸 */
export function rangeDrawing(p: Pattern, ctx: SimContext, snap: Snapshot): RangeDrawing {
  const bx = ctx.bossHomeX;
  if (p.shape === 'projectile') {
    if (p.bullets?.length) return { zones: [], extras: [], cuts: [], paths: p.bullets.map((b, index) => ({ pts: extendToEdge(bulletPath(b, snap, ctx), ctx), r: b.radius, index })) };
    const r = num(p, 'radius', 8);
    return { zones: [], extras: [], cuts: [], paths: bulletAngles(p, snap).map((a, index) => ({ pts: [{ x: bx, y: MUZZLE_Y }, pathToEdge(bx, MUZZLE_Y, a, ctx)], r, index })) };
  }
  // 전조 순간의 윤곽 = 공격 범위 전체 (돌진은 지나가는 길 전체). 더한 상자는 따로
  const hz = patternHazards(p, snap, 0, ctx);
  const zones = p.shape === 'dash' ? hz.map((h) => h.shape) : hz.slice(0, 1).map((h) => h.shape);
  const ax = pieceAnchor(p, snap, ctx);
  const piece = (pc: RangePiece): PieceDrawing => ({ id: pc.id, rect: pieceRect(pc, ax, snap.facing) });
  const pieces = supportsPieces(p);
  return {
    zones,
    extras: pieces ? (p.extras ?? []).map(piece) : [],
    cuts: pieces ? (p.cuts ?? []).map(piece) : [],
    paths: [],
    dashEndX: p.shape === 'dash' ? bx + num(p, 'distance', 300) * snap.facing : undefined,
  };
}

/** 더한 상자·빈 칸을 쓸 수 있는 모양 */
export const supportsPieces = (p: Pattern) => p.shape === 'thrust' || p.shape === 'area' || p.shape === 'arc';

// ───────────── 실제로 쓰는 값 ─────────────

type Params = Pattern['params'];

/**
 * 2026-12-01에 생긴 값(찌르기 offset·centerY, 휘두르기 tiltDeg·centerY, 범위 shift·height, 돌진 height)이 없는
 * 예전 패턴은 시뮬레이션이 예전 모양 그대로 쓴다. 그 값을 채운 모양별 값 전체.
 */
const LEGACY: Partial<Record<Pattern['shape'], (p: Pattern) => Params>> = {
  arc: () => ({ tiltDeg: 0, centerY: ARC_Y }),
  thrust: () => ({ offset: 0, centerY: THRUST_Y }),
  area: (p) => ({ shift: 0, height: num(p, 'size', 160) * 0.8 }),
  dash: () => ({ height: BOSS_H }),
};

export function effectiveParams(p: Pattern): Params {
  return { ...DEFAULT_PARAMS[p.shape], ...(LEGACY[p.shape]?.(p) ?? {}), ...p.params };
}

// ───────────── 손잡이 · 끌기 ─────────────

export type HandleKey = 'left' | 'right' | 'top' | 'bottom' | 'radius' | 'angle' | 'size' | 'distance' | 'dashWidth' | 'direction' | 'spread';
export type RangeHandle = { key: HandleKey; x: number; y: number; label: string };

/** 끌기 단위(px). 0이면 맞추지 않음. 각도는 1px 단위면 1°, 아니면 5° */
const snapTo = (v: number, unit: number) => {
  const r = unit > 0 ? Math.round(v / unit) * unit : v;
  return Math.round(r * 1000) / 1000 + 0; // −0 → 0
};
const angleUnit = (unit: number) => (unit > 0 && unit <= 1 ? 1 : unit > 0 ? 5 : 0);

/** 직사각형 범위의 네 변 (아레나 좌표) */
export type Box = { xl: number; xr: number; yb: number; yt: number };

const frontOf = (ctx: SimContext, snap: Snapshot) => ctx.bossHomeX + (snap.facing * BOSS_W) / 2;
const areaAnchor = (p: Pattern, ctx: SimContext, snap: Snapshot) => (str(p, 'at', 'player') === 'player' ? snap.targetX : ctx.bossHomeX);
const isRectArea = (p: Pattern) => p.shape === 'area' && str(p, 'form', 'rect') !== 'circle';

/** 찌르기·사각 범위의 상자. 다른 모양은 null */
export function rangeBox(p: Pattern, ctx: SimContext, snap: Snapshot): Box | null {
  const e = effectiveParams(p);
  const f = snap.facing;
  if (p.shape === 'thrust') {
    const front = frontOf(ctx, snap);
    const off = Number(e.offset);
    const len = Number(e.length);
    const w = Number(e.width);
    const cy = Number(e.centerY);
    const a = front + f * off;
    const b = front + f * (off + len);
    return { xl: Math.min(a, b), xr: Math.max(a, b), yb: cy - w / 2, yt: cy + w / 2 };
  }
  if (isRectArea(p)) {
    const cx = areaAnchor(p, ctx, snap) + f * Number(e.shift);
    const size = Number(e.size);
    return { xl: cx - size / 2, xr: cx + size / 2, yb: 0, yt: Number(e.height) };
  }
  return null;
}

const fix = (v: number) => Math.round(v * 1000) / 1000 + 0;

/** 상자 → 모양별 값 (찌르기·사각 범위). 맞추기는 하지 않는다(부르는 쪽에서). 사각 범위는 바닥에서 솟으므로 아랫변은 늘 0 */
export function boxToParams(p: Pattern, b: Box, ctx: SimContext, snap: Snapshot, minSize = 1): Params {
  const e = effectiveParams(p);
  const f = snap.facing;
  if (p.shape === 'thrust') {
    const front = frontOf(ctx, snap);
    const d = (x: number) => f * (x - front);
    const near = fix(Math.max(0, Math.min(d(b.xl), d(b.xr))));
    const far = fix(Math.max(near + minSize, Math.max(d(b.xl), d(b.xr))));
    const yb = fix(Math.max(0, Math.min(b.yb, b.yt)));
    const yt = fix(Math.max(yb + minSize, Math.max(b.yb, b.yt)));
    return { ...e, offset: near, length: fix(far - near), width: fix(yt - yb), centerY: fix((yb + yt) / 2) };
  }
  if (p.shape === 'area') {
    const anchor = areaAnchor(p, ctx, snap);
    const l = fix(Math.min(b.xl, b.xr) - anchor);
    const r = fix(Math.max(l + minSize, Math.max(b.xl, b.xr) - anchor));
    const next: Params = { ...e, size: fix(r - l), shift: fix(f * ((l + r) / 2)) };
    if (isRectArea(p)) next.height = fix(Math.max(minSize, b.yb, b.yt));
    return next;
  }
  return e;
}

/** 가로 위치를 끌기 단위에 맞춘다: 찌르기는 보스 앞에서 잰 거리, 범위는 기준(보스·플레이어)에서 잰 거리로 */
function snapXFn(p: Pattern, ctx: SimContext, snap: Snapshot, unit: number): (x: number) => number {
  if (p.shape === 'thrust') {
    const front = frontOf(ctx, snap);
    const f = snap.facing;
    return (x) => front + f * snapTo(f * (x - front), unit);
  }
  const anchor = areaAnchor(p, ctx, snap);
  return (x) => anchor + snapTo(x - anchor, unit);
}

/** 휘두르기: 가운데 방향(라디안)과 보는 쪽 */
function arcFrame(p: Pattern, snap: Snapshot) {
  const e = effectiveParams(p);
  const dir = str(p, 'direction', 'player') === 'player' ? snap.facing : -1;
  const tilt = rad(Number(e.tiltDeg));
  return { e, dir, mid: dir > 0 ? tilt : Math.PI - tilt, cy: Number(e.centerY), r: Number(e.radius), half: rad(Number(e.angleDeg) / 2) };
}

/** 모양별 손잡이 위치 */
export function rangeHandles(p: Pattern, ctx: SimContext, snap: Snapshot): RangeHandle[] {
  const f = snap.facing;
  const bx = ctx.bossHomeX;
  const e = effectiveParams(p);
  switch (p.shape) {
    case 'thrust':
    case 'area': {
      const b = rangeBox(p, ctx, snap);
      const name = p.shape === 'thrust' ? '찌르기' : '범위';
      if (!b) {
        // 둥근 범위
        const cx = areaAnchor(p, ctx, snap) + f * Number(e.shift);
        const r = Number(e.size) / 2;
        return [{ key: 'size', x: cx + r * Math.SQRT1_2, y: r * Math.SQRT1_2, label: '범위 크기' }];
      }
      const mx = (b.xl + b.xr) / 2;
      const my = (b.yb + b.yt) / 2;
      const out: RangeHandle[] = [
        { key: 'left', x: b.xl, y: my, label: `${name} 왼쪽 끝` },
        { key: 'right', x: b.xr, y: my, label: `${name} 오른쪽 끝` },
        { key: 'top', x: mx, y: b.yt, label: `${name} 윗변` },
      ];
      if (p.shape === 'thrust') out.push({ key: 'bottom', x: mx, y: b.yb, label: `${name} 아랫변` });
      return out;
    }
    case 'arc': {
      const a = arcFrame(p, snap);
      const edge = a.mid + a.dir * a.half; // 위쪽 가장자리
      return [
        { key: 'radius', x: bx + Math.cos(a.mid) * a.r, y: a.cy + Math.sin(a.mid) * a.r, label: '휘두르기 반지름·기울기' },
        { key: 'angle', x: bx + Math.cos(edge) * a.r, y: a.cy + Math.sin(edge) * a.r, label: '휘두르기 각도' },
      ];
    }
    case 'dash': {
      const end = bx + Number(e.distance) * f;
      const w = Number(e.width);
      const h = Number(e.height);
      return [
        { key: 'distance', x: end, y: h / 2, label: '돌진 거리' },
        { key: 'dashWidth', x: end + (f * w) / 2, y: h / 2, label: '돌진 폭' },
        { key: 'top', x: end, y: h, label: '돌진 높이' },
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

const HANDLE_REACH = 130;

/** 휘두르기: pt 쪽으로 반지름과 기울기 */
function arcPoint(p: Pattern, pt: Point, ctx: SimContext, snap: Snapshot, unit: number): Params {
  const a = arcFrame(p, snap);
  const dx = pt.x - ctx.bossHomeX;
  const dy = pt.y - a.cy;
  const tilt = deg(a.dir > 0 ? Math.atan2(dy, dx) : Math.atan2(dy, -dx));
  return { ...a.e, radius: Math.max(Math.max(unit, 1), snapTo(Math.hypot(dx, dy), unit)), tiltDeg: clamp(snapTo(tilt, angleUnit(unit)), -90, 90) };
}

/** 손잡이 하나를 pt로 끌었을 때의 새 모양별 값 (unit: 끌기 단위 px) */
export function dragHandle(p: Pattern, key: HandleKey, pt: Point, ctx: SimContext, snap: Snapshot, unit = 5): Params {
  const f = snap.facing;
  const bx = ctx.bossHomeX;
  const e = effectiveParams(p);
  const u = Math.max(unit, 1);
  const au = angleUnit(unit);
  const box = rangeBox(p, ctx, snap);
  if (box && (key === 'left' || key === 'right' || key === 'top' || key === 'bottom')) {
    // 끄는 변만 단위에 맞추고 나머지 변은 그대로 둔다
    const sx = snapXFn(p, ctx, snap, unit);
    const b = { ...box };
    if (key === 'left') b.xl = Math.min(sx(pt.x), b.xr - u);
    if (key === 'right') b.xr = Math.max(sx(pt.x), b.xl + u);
    if (key === 'top') b.yt = Math.max(snapTo(pt.y, unit), b.yb + u);
    if (key === 'bottom') b.yb = clamp(snapTo(pt.y, unit), 0, b.yt - u);
    return boxToParams(p, b, ctx, snap, u);
  }
  switch (key) {
    case 'radius':
      return arcPoint(p, pt, ctx, snap, unit);
    case 'angle': {
      const a = arcFrame(p, snap);
      return { ...e, angleDeg: clamp(snapTo(2 * deg(angleDiff(Math.atan2(pt.y - a.cy, pt.x - bx), a.mid)), au), Math.max(au, 1), 360) };
    }
    case 'size': {
      const cx = areaAnchor(p, ctx, snap) + f * Number(e.shift);
      return { ...e, size: Math.max(u, snapTo(2 * Math.hypot(pt.x - cx, Math.max(0, pt.y)), unit)) };
    }
    case 'distance':
      return { ...e, distance: Math.max(0, snapTo(f * (pt.x - bx), unit)) };
    case 'dashWidth':
      return { ...e, width: Math.max(u, snapTo(2 * Math.abs(pt.x - (bx + Number(e.distance) * f)), unit)) };
    case 'top':
      // 돌진 높이 (찌르기·사각 범위는 위에서 처리)
      return p.shape === 'dash' ? { ...e, height: Math.max(u, snapTo(pt.y, unit)) } : e;
    case 'direction':
      return { ...e, angleDeg: norm360(snapTo(deg(Math.atan2(pt.y - MUZZLE_Y, pt.x - bx)), au)) };
    case 'spread': {
      const a = Math.atan2(pt.y - MUZZLE_Y, pt.x - bx);
      const aim = str(p, 'aim', 'player');
      if (aim === 'spiral') return { ...e, spreadDeg: norm360(snapTo(deg(a) - num(p, 'angleDeg', 180), au)) };
      return { ...e, spreadDeg: clamp(snapTo(2 * deg(angleDiff(a, aim === 'player' ? snap.aim : rad(num(p, 'angleDeg', 180)))), au), 0, 360) };
    }
    default:
      return e;
  }
}

/**
 * 빈 곳을 from에서 to까지 끌어 그리기.
 * 찌르기·사각 범위: 끈 상자 그대로가 범위가 된다(사각 범위는 바닥에서 솟으므로 윗변만). 둥근 범위: 상자 폭이 지름.
 * 휘두르기: to까지 닿게(반지름·기울기). 돌진: to까지 돌진, 높이는 상자 윗변. 탄막: to 쪽으로(조준 player면 퍼짐).
 */
export function drawBox(p: Pattern, from: Point, to: Point, ctx: SimContext, snap: Snapshot, unit = 5): Params {
  const e = effectiveParams(p);
  const f = snap.facing;
  const u = Math.max(unit, 1);
  const b: Box = { xl: Math.min(from.x, to.x), xr: Math.max(from.x, to.x), yb: Math.min(from.y, to.y), yt: Math.max(from.y, to.y) };
  if (p.shape === 'thrust' || p.shape === 'area') {
    const sx = snapXFn(p, ctx, snap, unit);
    const s: Box = { xl: sx(b.xl), xr: sx(b.xr), yb: snapTo(b.yb, unit), yt: snapTo(b.yt, unit) };
    return boxToParams(p, isRectArea(p) || p.shape === 'thrust' ? s : { ...s, yb: 0, yt: 0 }, ctx, snap, u);
  }
  switch (p.shape) {
    case 'arc':
      return arcPoint(p, to, ctx, snap, unit);
    case 'dash':
      return { ...e, distance: Math.max(0, snapTo(f * (to.x - ctx.bossHomeX), unit)), height: Math.max(Math.max(unit, 1), snapTo(b.yt, unit)) };
    case 'projectile':
      if (str(p, 'aim', 'player') !== 'player') return dragHandle(p, 'direction', to, ctx, snap, unit);
      return Math.floor(num(p, 'count', 1)) > 1 ? dragHandle(p, 'spread', to, ctx, snap, unit) : e;
  }
}

/** 범위 안을 잡고 끌어 옮기기 (start: 끌기 시작할 때의 패턴, delta: 누른 곳에서 움직인 거리). 찌르기·범위는 상자째, 휘두르기는 중심 높이만 */
export function moveRange(start: Pattern, delta: Point, ctx: SimContext, snap: Snapshot, unit = 5): Params {
  const e = effectiveParams(start);
  const b = rangeBox(start, ctx, snap);
  // 움직인 거리를 단위에 맞춘다 (크기는 그대로). 범위는 바닥에서 솟으므로 가로로만
  const dx = snapTo(delta.x, unit);
  const dy = start.shape === 'area' ? 0 : snapTo(delta.y, unit);
  if (b) return boxToParams(start, { xl: b.xl + dx, xr: b.xr + dx, yb: b.yb + dy, yt: b.yt + dy }, ctx, snap, Math.max(unit, 1));
  if (start.shape === 'area') {
    // 둥근 범위: 가로로만
    const u = Math.max(unit, 1);
    return { ...e, shift: snapTo(Number(e.shift) + snap.facing * delta.x, u) };
  }
  if (start.shape === 'arc') return { ...e, centerY: Math.max(0, snapTo(Number(e.centerY) + delta.y, unit)) };
  return e;
}

/** 잡고 옮길 수 있는 모양인가 */
export const movable = (p: Pattern) => p.shape === 'thrust' || p.shape === 'area' || p.shape === 'arc';

/**
 * 범위를 옮길 때 더한 상자·빈 칸도 같이: 찌르기·휘두르기의 상자는 보스 앞쪽 기준이라 같은 만큼 옮기고,
 * 범위의 상자는 범위 가운데 기준이라 저절로 따라간다.
 */
export function moveRangeAll(start: Pattern, delta: Point, ctx: SimContext, snap: Snapshot, unit = 5): Partial<Pattern> {
  const params = moveRange(start, delta, ctx, snap, unit);
  if (start.shape === 'area' || !supportsPieces(start)) return { params };
  const before = effectiveParams(start);
  const dFace = start.shape === 'thrust' ? Number(params.offset) - Number(before.offset) : 0;
  const dy = Number(params.centerY) - Number(before.centerY);
  const moved = (pc: RangePiece): RangePiece => ({ ...pc, from: fix(pc.from + dFace), to: fix(pc.to + dFace), bottom: fix(pc.bottom + dy), top: fix(pc.top + dy) });
  const out: Partial<Pattern> = { params };
  if (start.extras) out.extras = start.extras.map(moved);
  if (start.cuts) out.cuts = start.cuts.map(moved);
  return out;
}

// ───────────── 더한 상자 · 빈 칸 ─────────────

export type PieceKind = 'extras' | 'cuts';
export const PIECE_LABELS: Record<PieceKind, string> = { extras: '더한 상자', cuts: '빈 칸' };

/** 아레나 상자 → 더한 상자·빈 칸 (기준점에서 보는 쪽으로 잰 값) */
export function boxToPiece(id: string, b: Box, p: Pattern, ctx: SimContext, snap: Snapshot, minSize = 1): RangePiece {
  const ax = pieceAnchor(p, snap, ctx);
  const f = snap.facing;
  const d = (x: number) => f * (x - ax);
  const from = fix(Math.min(d(b.xl), d(b.xr)));
  const to = fix(Math.max(from + minSize, Math.max(d(b.xl), d(b.xr))));
  const bottom = fix(Math.max(0, Math.min(b.yb, b.yt)));
  const top = fix(Math.max(bottom + minSize, Math.max(b.yb, b.yt)));
  return { id, from, to, bottom, top };
}

export function pieceBox(pc: RangePiece, p: Pattern, ctx: SimContext, snap: Snapshot): Box {
  const r = pieceRect(pc, pieceAnchor(p, snap, ctx), snap.facing);
  return { xl: r.x, xr: r.x + r.w, yb: r.y, yt: r.y + r.h };
}

/** 기준점에서 보는 쪽으로 잰 거리를 끌기 단위에 맞춘다 */
function snapPieceX(p: Pattern, ctx: SimContext, snap: Snapshot, unit: number) {
  const ax = pieceAnchor(p, snap, ctx);
  const f = snap.facing;
  return (x: number) => ax + f * snapTo(f * (x - ax), unit);
}

/** 빈 곳을 끌어 더한 상자·빈 칸 하나를 그린다 */
export function drawPiece(id: string, p: Pattern, from: Point, to: Point, ctx: SimContext, snap: Snapshot, unit = 5): RangePiece {
  const sx = snapPieceX(p, ctx, snap, unit);
  const b: Box = { xl: sx(Math.min(from.x, to.x)), xr: sx(Math.max(from.x, to.x)), yb: snapTo(Math.min(from.y, to.y), unit), yt: snapTo(Math.max(from.y, to.y), unit) };
  return boxToPiece(id, b, p, ctx, snap, Math.max(unit, 1));
}

/** 상자의 변 하나를 끈다 (끄는 변만 단위에 맞춤) */
export function dragPieceEdge(pc: RangePiece, key: 'left' | 'right' | 'top' | 'bottom', pt: Point, p: Pattern, ctx: SimContext, snap: Snapshot, unit = 5): RangePiece {
  const u = Math.max(unit, 1);
  const sx = snapPieceX(p, ctx, snap, unit);
  const b = pieceBox(pc, p, ctx, snap);
  if (key === 'left') b.xl = Math.min(sx(pt.x), b.xr - u);
  if (key === 'right') b.xr = Math.max(sx(pt.x), b.xl + u);
  if (key === 'top') b.yt = Math.max(snapTo(pt.y, unit), b.yb + u);
  if (key === 'bottom') b.yb = clamp(snapTo(pt.y, unit), 0, b.yt - u);
  return boxToPiece(pc.id, b, p, ctx, snap, u);
}

/** 상자를 잡고 옮긴다 (크기 그대로, 바닥 아래로는 안 내려감) */
export function movePiece(pc: RangePiece, delta: Point, p: Pattern, ctx: SimContext, snap: Snapshot, unit = 5): RangePiece {
  const b = pieceBox(pc, p, ctx, snap);
  const dx = snapTo(delta.x, unit);
  const dy = Math.max(-b.yb, snapTo(delta.y, unit));
  return boxToPiece(pc.id, { xl: b.xl + dx, xr: b.xr + dx, yb: b.yb + dy, yt: b.yt + dy }, p, ctx, snap, 0);
}

/** 상자의 네 변 손잡이 */
export function pieceHandles(pc: RangePiece, p: Pattern, ctx: SimContext, snap: Snapshot): { key: 'left' | 'right' | 'top' | 'bottom'; x: number; y: number }[] {
  const b = pieceBox(pc, p, ctx, snap);
  const mx = (b.xl + b.xr) / 2;
  const my = (b.yb + b.yt) / 2;
  return [
    { key: 'left', x: b.xl, y: my },
    { key: 'right', x: b.xr, y: my },
    { key: 'top', x: mx, y: b.yt },
    { key: 'bottom', x: mx, y: b.yb },
  ];
}

// ───────────── 탄 하나하나 ─────────────

export function newBullet(id: string): Bullet {
  return { id, delayMs: 0, speed: 400, radius: 8, aim: false, origin: { x: 0, y: Math.round(MUZZLE_Y) }, points: [{ x: 100, y: 0 }] };
}

/** 탄의 좌표계: 발사 위치(아레나), 아레나 점 ↔ 탄 좌표(보는 쪽 +x, 위 +y, 조준이면 돌린 좌표) */
function bulletFrame(b: Bullet, ctx: SimContext, snap: Snapshot) {
  const f = snap.facing;
  const ox = ctx.bossHomeX + f * b.origin.x;
  const oy = b.origin.y;
  const a = b.aim ? Math.atan2(snap.targetY - oy, f * (snap.targetX - ox)) : 0;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return {
    origin: { x: ox, y: oy },
    toFrame: (pt: Point): Point => {
      const vx = f * (pt.x - ox);
      const vy = pt.y - oy;
      return { x: vx * c + vy * s, y: -vx * s + vy * c };
    },
  };
}

export type BulletHandle = { key: 'origin' | number; x: number; y: number; label: string };

/** 탄 하나의 손잡이: 발사 위치, 지나가는 점들 */
export function bulletHandles(b: Bullet, ctx: SimContext, snap: Snapshot): BulletHandle[] {
  const pts = bulletPath(b, snap, ctx);
  return pts.map((q, i) => (i === 0 ? { key: 'origin' as const, ...q, label: '발사 위치' } : { key: i - 1, ...q, label: i === 1 ? '첫 방향' : `꺾는 점 ${i - 1}` }));
}

const snapPoint = (q: Point, unit: number): Point => ({ x: snapTo(q.x, unit), y: snapTo(q.y, unit) });

/** 지나가는 점 하나를 아레나의 pt로 옮긴다 */
export function moveBulletPoint(b: Bullet, i: number, pt: Point, ctx: SimContext, snap: Snapshot, unit = 5): Bullet {
  const q = snapPoint(bulletFrame(b, ctx, snap).toFrame(pt), unit);
  return { ...b, points: b.points.map((x, k) => (k === i ? q : x)) };
}

/** 발사 위치를 옮긴다 (지나가는 점은 발사 위치 기준이라 길 전체가 따라감) */
export function moveBulletOrigin(b: Bullet, pt: Point, ctx: SimContext, snap: Snapshot, unit = 5): Bullet {
  return { ...b, origin: { x: snapTo(snap.facing * (pt.x - ctx.bossHomeX), unit), y: Math.max(0, snapTo(pt.y, unit)) } };
}

/** 새 탄: template의 발사 위치·속도·크기·조준을 이어받아 pt 쪽으로 */
export function bulletToward(id: string, template: Bullet, pt: Point, ctx: SimContext, snap: Snapshot, unit = 5): Bullet {
  const base: Bullet = { ...template, id, points: [{ x: 100, y: 0 }] };
  const q = snapPoint(bulletFrame(base, ctx, snap).toFrame(pt), unit);
  return { ...base, points: [Math.hypot(q.x, q.y) > 0 ? q : { x: 100, y: 0 }] };
}

/** 꺾는 점 하나 더하기: 마지막 방향으로 100px 더 간 곳 */
export function addBend(b: Bullet): Bullet {
  const last = b.points[b.points.length - 1];
  const prev = b.points.length > 1 ? b.points[b.points.length - 2] : { x: 0, y: 0 };
  const len = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
  const k = 100 / len;
  return { ...b, points: [...b.points, { x: fix(last.x + (last.x - prev.x) * k), y: fix(last.y + (last.y - prev.y) * k) }] };
}

/** 지나가는 점 하나 빼기 (첫 방향 점은 남긴다) */
export function removeBend(b: Bullet, i: number): Bullet {
  if (b.points.length <= 1) return b;
  return { ...b, points: b.points.filter((_, k) => k !== i) };
}

/** 지금 한꺼번에 값(탄 수·퍼짐·조준·간격)을 탄 하나하나로 바꾼다. 보스가 지금 보는 쪽 기준 */
export function bulletsFromParams(p: Pattern, snap: Snapshot, newId: () => string): Bullet[] {
  const count = Math.max(0, Math.floor(num(p, 'count', 1)));
  const spread = num(p, 'spreadDeg', 0);
  const fixed = num(p, 'angleDeg', 180);
  const aim = str(p, 'aim', 'player');
  const interval = num(p, 'intervalMs', 0);
  const r1 = (v: number) => Math.round(v * 10) / 10 + 0;
  return Array.from({ length: count }, (_, k) => {
    let rel: number; // 탄 좌표계 각도(도)
    // 조준 player: 아레나에서 조준선 기준 δ만큼 벌어진 탄은, 보스가 왼쪽을 보면 탄 좌표계에서 −δ (좌우가 뒤집히므로)
    if (aim === 'player') rel = snap.facing * (count > 1 ? -spread / 2 + (k * spread) / (count - 1) : 0);
    else {
      const absDeg = aim === 'spiral' ? fixed + k * spread : count > 1 ? fixed - spread / 2 + (k * spread) / (count - 1) : fixed;
      const a = rad(absDeg);
      rel = deg(Math.atan2(Math.sin(a), snap.facing * Math.cos(a)));
    }
    return {
      id: newId(),
      delayMs: k * interval,
      speed: num(p, 'speed', 400),
      radius: num(p, 'radius', 8),
      aim: aim === 'player',
      origin: { x: 0, y: r1(MUZZLE_Y) },
      points: [{ x: r1(100 * Math.cos(rad(rel))), y: r1(100 * Math.sin(rad(rel))) }],
    };
  });
}

// ───────────── 보스 기준 숫자 (찌르기·보스 위치 사각 범위) ─────────────

/** 보스 몸 앞쪽에서 보는 방향으로 잰 거리(−는 보스 쪽·뒤)와 바닥에서 높이 */
export type BoxFields = { near: number; far: number; bottom: number; top: number };

export function boxFields(p: Pattern, ctx: SimContext, snap: Snapshot): BoxFields | null {
  if (p.shape === 'area' && str(p, 'at', 'player') === 'player') return null;
  const b = rangeBox(p, ctx, snap);
  if (!b) return null;
  const front = frontOf(ctx, snap);
  const d = (x: number) => Math.round(snap.facing * (x - front) * 1000) / 1000;
  return { near: Math.min(d(b.xl), d(b.xr)), far: Math.max(d(b.xl), d(b.xr)), bottom: b.yb, top: b.yt };
}

/** 숫자로 넣은 보스 기준 범위 → 모양별 값 (맞추지 않고 그대로) */
export function fieldsToParams(p: Pattern, v: BoxFields, ctx: SimContext, snap: Snapshot): Params {
  const front = frontOf(ctx, snap);
  const x = (d: number) => front + snap.facing * d;
  return boxToParams(p, { xl: x(v.near), xr: x(v.far), yb: v.bottom, yt: v.top }, ctx, snap, 1);
}

// ───────────── 지금 범위를 글로 ─────────────

/** 정지 화면 위에 띄우는 한 줄: '보스 앞 0~220px · 높이 28~68px' (탄막은 방향·퍼짐) */
export function rangeReadout(p: Pattern, ctx: SimContext, snap: Snapshot): string {
  if (p.shape === 'projectile' && p.bullets?.length) {
    const bends = p.bullets.reduce((n, b) => n + b.points.length - 1, 0);
    return `탄 ${p.bullets.length}발 (하나하나) · 꺾는 점 ${bends}개`;
  }
  if (p.shape === 'projectile') {
    const aim = str(p, 'aim', 'player');
    const base = aim === 'player' ? `플레이어 조준` : `방향 ${Math.round(num(p, 'angleDeg', 180))}°`;
    return `${base} · 퍼짐 ${Math.round(num(p, 'spreadDeg', 0))}° · 탄 ${Math.floor(num(p, 'count', 1))}개`;
  }
  let b: RangeBounds | null = null;
  for (const s of rangeDrawing(p, ctx, snap).zones) {
    const x = shapeBox(s);
    if (x) b = b ? { x1: Math.min(b.x1, x.x1), x2: Math.max(b.x2, x.x2), y1: Math.min(b.y1, x.y1), y2: Math.max(b.y2, x.y2) } : x;
  }
  if (!b) return '';
  const y1 = Math.max(0, b.y1);
  const r = (v: number) => Math.round(v * 10) / 10;
  const extra = p.shape === 'arc' ? ` · 각도 ${r(num(p, 'angleDeg', 120))}° · 기울기 ${r(Number(effectiveParams(p).tiltDeg))}°` : '';
  const pieces = [p.extras?.length ? `더한 상자 ${p.extras.length}` : '', p.cuts?.length ? `빈 칸 ${p.cuts.length}` : ''].filter(Boolean).join(' · ');
  return `${describeExtent(b.x1, b.x2, ctx)} · 높이 ${r(y1)}~${r(b.y2)}px${extra}${pieces ? ` · ${pieces}` : ''}`;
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
  if (!sc0.ctx.control.walk) return null; // 걷기를 쓰지 않음
  const { x0, times, active } = sc0.frames(x);
  const mc = sc0.moveClamp(x0);
  const ok = (T: number) =>
    ([-1, 1] as const).some((d) =>
      times.every((t, i) => {
        const shapes = active[i];
        if (!shapes.length) return true;
        const body = playerRect({ x: mc(x0 + (d * speed * (t + T)) / 1000), y: 0 }, sc0.ctx);
        return !shapes.some((h) => hazardHits(h, body));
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
  // 조작 범위 안에서만 (보스 몸이 막으면 보스 몸 자리는 뺀다)
  const { lo, hi } = movableSpan(sc.ctx);
  const blocked = (x: number) => sc.ctx.control.bossBlocks && Math.abs(x - sc.ctx.bossHomeX) < BOSS_W / 2 + boss.player.width / 2;
  const xs: number[] = [];
  for (let x = lo; x <= hi + 1e-6; x += step) if (!blocked(x)) xs.push(x);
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
