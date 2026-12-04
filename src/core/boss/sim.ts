// 보스 패턴 시뮬레이션 (SPEC 모듈 E '2D 패턴 미리보기', 횡스크롤).
// 1/60초 고정 스텝 함수: (상태, 조작) → 다음 상태. 난수는 타임라인의 고정 시드뿐이라 같은 입력이면 같은 결과다.
// 좌표: x는 오른쪽, y는 바닥(0)에서 위로. 그리기(Canvas)는 화면 쪽에서 y를 뒤집는다.
import type { Boss, Bullet, Pattern, Phase, PlayerControl, RangePiece } from '../../db/types';
import { buildTimeline } from './pressure';

export const DT = 1000 / 60;
export const BOSS_W = 64;
export const BOSS_H = 96;
/** 탄·휘두르기·찌르기가 나오는 높이 (보스 몸 기준) */
export const MUZZLE_Y = BOSS_H * 0.6;
export const ARC_Y = BOSS_H * 0.55;
export const THRUST_Y = BOSS_H * 0.5;

export type Rect = { kind: 'rect'; x: number; y: number; w: number; h: number };
/** inner: 안쪽 빈 반지름(도넛, 2026-12-01) */
export type Circle = { kind: 'circle'; cx: number; cy: number; r: number; inner?: number };
/** 부채꼴: 가운데 각 mid, 반쪽 폭 half (라디안, y 위쪽 기준 반시계) */
export type Sector = { kind: 'sector'; cx: number; cy: number; r: number; mid: number; half: number; inner?: number };
export type Line = { kind: 'line'; x1: number; y1: number; x2: number; y2: number };
export type Shape = Rect | Circle | Sector | Line;

export type Slot = { index: number; patternId: string; start: number; end: number };

/** 패턴이 시작할 때(전조 시작) 찍어 두는 값: 플레이어를 노리는 패턴은 이 순간의 위치를 쓴다 */
/** targetX·targetY: 패턴 시작 순간 플레이어 몸 가운데 */
export type Snapshot = { slot: number; patternId: string; start: number; facing: -1 | 1; targetX: number; targetY: number; aim: number };

/** 보스 전체 재생에서 페이즈 하나가 차지하는 시간 */
export type PhaseSpan = { id: string; name: string; start: number; end: number };

export type SimContext = {
  arena: Boss['arena'];
  player: Boss['player'];
  /** 플레이어 조작 범위 (빈 값은 채워 둠) */
  control: PlayerControl;
  patterns: Map<string, Pattern>;
  slots: Slot[];
  bossHomeX: number;
  playerStartX: number;
  /** 보스 전체 재생일 때 페이즈 구간 */
  phases?: PhaseSpan[];
};

export type SimMode =
  | { kind: 'pattern'; patternId: string }
  | { kind: 'phase'; phase: Pick<Phase, 'id' | 'patterns' | 'sequence'> }
  /** 보스 전체: 페이즈 순서대로 phaseMs씩 (2026-12-02) */
  | { kind: 'boss'; phases: Pick<Phase, 'id' | 'name' | 'order' | 'patterns' | 'sequence'>[]; phaseMs: number };

/** 조작 범위 기본값: 아레나 전체, 왼쪽에서 160px에 서서, 보스 몸 통과, 모든 조작 */
export function resolveControl(boss: { arena: Boss['arena']; control?: PlayerControl }): PlayerControl {
  return { minX: 0, maxX: boss.arena.width, startX: 160, bossBlocks: false, walk: true, jump: true, dodge: true, ...boss.control };
}

/** 플레이어 몸 가운데가 갈 수 있는 가로 범위 */
export function movableSpan(ctx: Pick<SimContext, 'arena' | 'player' | 'control'>): { lo: number; hi: number } {
  const w = ctx.player.width / 2;
  const lo = Math.max(w, ctx.control.minX + w);
  const hi = Math.min(ctx.arena.width - w, ctx.control.maxX - w);
  return hi >= lo ? { lo, hi } : { lo: (lo + hi) / 2, hi: (lo + hi) / 2 };
}

/** 보스 몸을 지나갈 수 없을 때 x0 쪽에 머물게 하는 경계 (보스 몸 가운데 bx 기준) */
function bossEdge(ctx: Pick<SimContext, 'player'>, bx: number, leftSide: boolean) {
  return leftSide ? bx - BOSS_W / 2 - ctx.player.width / 2 : bx + BOSS_W / 2 + ctx.player.width / 2;
}

const cycleOf = (p: Pattern) => p.telegraphMs + p.activeMs + p.recoveryMs + p.cooldownMs;

/** 시뮬레이션 준비: 패턴 하나 반복이면 주기를 이어 붙이고, 페이즈 시퀀스면 고정 시드 타임라인을 쓴다 */
export function makeContext(boss: Pick<Boss, 'arena' | 'player'> & { control?: PlayerControl }, patterns: Pattern[], mode: SimMode, durationMs = 10 * 60 * 1000): SimContext {
  const map = new Map(patterns.map((p) => [p.id, p]));
  let slots: Slot[] = [];
  let phases: PhaseSpan[] | undefined;
  if (mode.kind === 'boss') {
    // 페이즈 순서대로 phaseMs씩 이어 붙인다. 페이즈 끝 전에 시작한 패턴은 끝까지 간다
    const sorted = [...mode.phases].sort((a, b) => a.order - b.order);
    phases = sorted.map((ph, k) => ({ id: ph.id, name: ph.name, start: k * mode.phaseMs, end: (k + 1) * mode.phaseMs }));
    let idx = 0;
    sorted.forEach((ph, k) => {
      for (const p of ph.patterns) map.set(p.id, p);
      for (const s of buildTimeline(ph, mode.phaseMs)) if (s.start < mode.phaseMs) slots.push({ index: idx++, patternId: s.patternId, start: k * mode.phaseMs + s.start, end: k * mode.phaseMs + s.end });
    });
  } else if (mode.kind === 'pattern') {
    const p = map.get(mode.patternId);
    if (p) {
      const c = Math.max(1, cycleOf(p));
      for (let t = 0, i = 0; t < durationMs; t += c, i++) slots.push({ index: i, patternId: p.id, start: t, end: t + c });
    }
  } else {
    slots = buildTimeline(mode.phase, durationMs).map((s, i) => ({ index: i, patternId: s.patternId, start: s.start, end: s.end }));
  }
  const control = resolveControl(boss);
  const base = { arena: boss.arena, player: boss.player, control };
  const { lo, hi } = movableSpan(base);
  const bossHomeX = boss.arena.width - 160;
  let startX = Math.min(hi, Math.max(lo, control.startX));
  if (control.bossBlocks && Math.abs(startX - bossHomeX) < BOSS_W / 2 + boss.player.width / 2) startX = Math.min(hi, Math.max(lo, bossEdge(base, bossHomeX, startX <= bossHomeX)));
  return { ...base, patterns: map, slots, bossHomeX, playerStartX: startX, ...(phases ? { phases } : {}) };
}

// ───────────── 겹침 판정 ─────────────

const rectRect = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function circleRect(c: Circle, r: Rect) {
  const nx = Math.max(r.x, Math.min(c.cx, r.x + r.w));
  const ny = Math.max(r.y, Math.min(c.cy, r.y + r.h));
  return (c.cx - nx) ** 2 + (c.cy - ny) ** 2 <= c.r * c.r;
}

const angleDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

function inSector(s: Sector, x: number, y: number) {
  const dx = x - s.cx;
  const dy = y - s.cy;
  return dx * dx + dy * dy <= s.r * s.r && angleDiff(Math.atan2(dy, dx), s.mid) <= s.half;
}

/** 부채꼴과 직사각형: 직사각형의 모서리·변 가운데·중심 9곳 중 하나라도 부채꼴 안이거나, 부채꼴 중심이 직사각형 안이면 겹침 */
function sectorRect(s: Sector, r: Rect) {
  if (s.cx >= r.x && s.cx <= r.x + r.w && s.cy >= r.y && s.cy <= r.y + r.h) return true;
  for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) if (inSector(s, r.x + fx * r.w, r.y + fy * r.h)) return true;
  return false;
}

export function overlaps(shape: Shape, r: Rect): boolean {
  switch (shape.kind) {
    case 'rect':
      return rectRect(shape, r);
    case 'circle':
      return circleRect(shape, r);
    case 'sector':
      return sectorRect(shape, r);
    case 'line':
      return false;
  }
}

const EPS = 1e-9;

function intersectRect(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a.x, b.x);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y, b.y);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 - x1 > EPS && y2 - y1 > EPS ? { kind: 'rect', x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
}

/** 직사각형에서 빈 칸들을 뺀 나머지 조각들 (정확한 계산) */
export function rectMinus(r: Rect, cuts: Rect[]): Rect[] {
  let parts: Rect[] = [r];
  for (const c of cuts) {
    const next: Rect[] = [];
    for (const q of parts) {
      const i = intersectRect(q, c);
      if (!i) {
        next.push(q);
        continue;
      }
      const qr = q.x + q.w;
      const qt = q.y + q.h;
      const ir = i.x + i.w;
      const it = i.y + i.h;
      if (i.x - q.x > EPS) next.push({ kind: 'rect', x: q.x, y: q.y, w: i.x - q.x, h: q.h });
      if (qr - ir > EPS) next.push({ kind: 'rect', x: ir, y: q.y, w: qr - ir, h: q.h });
      if (i.y - q.y > EPS) next.push({ kind: 'rect', x: i.x, y: q.y, w: i.w, h: i.y - q.y });
      if (qt - it > EPS) next.push({ kind: 'rect', x: i.x, y: it, w: i.w, h: qt - it });
    }
    parts = next;
    if (!parts.length) break;
  }
  return parts;
}

function inShape(s: Shape, x: number, y: number): boolean {
  switch (s.kind) {
    case 'rect':
      return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
    case 'circle': {
      const d2 = (x - s.cx) ** 2 + (y - s.cy) ** 2;
      return d2 <= s.r * s.r && !(s.inner && d2 < s.inner * s.inner);
    }
    case 'sector': {
      const d2 = (x - s.cx) ** 2 + (y - s.cy) ** 2;
      return inSector(s, x, y) && !(s.inner && d2 < s.inner * s.inner);
    }
    case 'line':
      return false;
  }
}

function shapeBounds(s: Exclude<Shape, Line>): Rect {
  if (s.kind === 'rect') return s;
  return { kind: 'rect', x: s.cx - s.r, y: s.cy - s.r, w: 2 * s.r, h: 2 * s.r };
}

/**
 * 판정 하나가 몸에 닿나: 빈 칸(cuts)과 안쪽 빈 반지름(inner)을 뺀다.
 * 직사각형은 정확히 계산하고, 원·부채꼴에 빈 곳이 있으면 몸과 겹치는 곳을 4px 간격으로 찍어 본다.
 */
export function hazardHits(h: { shape: Shape; cuts?: Rect[] }, body: Rect): boolean {
  const s = h.shape;
  if (s.kind === 'line' || !overlaps(s, body)) return false;
  const inner = s.kind === 'circle' || s.kind === 'sector' ? (s.inner ?? 0) : 0;
  const cuts = h.cuts ?? [];
  if (!cuts.length && inner <= 0) return true;
  if (s.kind === 'rect') {
    const i = intersectRect(s, body);
    return !!i && rectMinus(i, cuts).length > 0;
  }
  const area = intersectRect(shapeBounds(s), body);
  if (!area) return false;
  const nx = Math.max(2, Math.ceil(area.w / 4));
  const ny = Math.max(2, Math.ceil(area.h / 4));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      const x = area.x + (area.w * i) / nx;
      const y = area.y + (area.h * j) / ny;
      if (inShape(s, x, y) && !cuts.some((c) => x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h)) return true;
    }
  }
  return false;
}

// ───────────── 패턴의 판정 도형 ─────────────

export const num = (p: Pattern, k: string, d: number) => {
  const v = Number(p.params[k]);
  return Number.isFinite(v) ? v : d;
};
export const str = (p: Pattern, k: string, d: string) => (typeof p.params[k] === 'string' ? (p.params[k] as string) : d);

/** 탄 방향들 (라디안) */
export function bulletAngles(p: Pattern, snap: Pick<Snapshot, 'aim'>): number[] {
  const count = Math.max(0, Math.floor(num(p, 'count', 1)));
  const spread = (num(p, 'spreadDeg', 0) * Math.PI) / 180;
  const fixed = (num(p, 'angleDeg', 180) * Math.PI) / 180;
  const aim = str(p, 'aim', 'player');
  return Array.from({ length: count }, (_, k) => {
    if (aim === 'spiral') return fixed + k * spread;
    const base = aim === 'player' ? snap.aim : fixed;
    return count > 1 ? base - spread / 2 + (k * spread) / (count - 1) : base;
  });
}

/** 돌진하는 보스의 x (전조 동안 제자리 → 공격 동안 이동 → 후딜 동안 도착한 곳 → 쿨다운엔 제자리로) */
export function bossXAt(p: Pattern | undefined, snap: Snapshot | undefined, rel: number, ctx: SimContext): number {
  if (!p || !snap || p.shape !== 'dash') return ctx.bossHomeX;
  const T = p.telegraphMs;
  const A = Math.max(1, p.activeMs);
  const dist = num(p, 'distance', 300) * snap.facing;
  if (rel < T) return ctx.bossHomeX;
  if (rel < T + A) return ctx.bossHomeX + (dist * (rel - T)) / A;
  if (rel < T + A + p.recoveryMs) return ctx.bossHomeX + dist;
  return ctx.bossHomeX;
}

/** cuts: 이 판정 안의 빈 칸 (맞지 않는 곳) */
export type Hazard = { key: string; shape: Shape; phase: 'telegraph' | 'active'; cuts?: Rect[] };

/** 탄이 아레나를 벗어날 때까지 걸리는 최대 시간 */
function flightMs(p: Pattern, ctx: SimContext) {
  const diag = Math.hypot(ctx.arena.width, ctx.arena.height);
  if (p.bullets?.length) {
    return Math.max(...p.bullets.map((b) => b.delayMs + ((pathLength(b) + diag + Math.abs(b.origin.x)) / Math.max(1, b.speed)) * 1000));
  }
  const speed = Math.max(1, num(p, 'speed', 400));
  return (diag / speed) * 1000;
}

// ───────────── 탄 하나하나 (2026-12-01) ─────────────

type XY = { x: number; y: number };

function pathLength(b: Bullet): number {
  let n = 0;
  let prev: XY = { x: 0, y: 0 };
  for (const q of b.points) {
    n += Math.hypot(q.x - prev.x, q.y - prev.y);
    prev = q;
  }
  return n;
}

/** 탄 한 발의 길 (아레나 좌표): 발사 위치 + 지나가는 점들. 조준을 켜면 보는 쪽(수평)을 플레이어 쪽으로 돌린다 */
export function bulletPath(b: Bullet, snap: Pick<Snapshot, 'facing' | 'targetX' | 'targetY'>, ctx: Pick<SimContext, 'bossHomeX'>): XY[] {
  const f = snap.facing;
  const ox = ctx.bossHomeX + f * b.origin.x;
  const oy = b.origin.y;
  const a = b.aim ? Math.atan2(snap.targetY - oy, f * (snap.targetX - ox)) : 0;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [{ x: ox, y: oy }, ...b.points.map((q) => ({ x: ox + f * (q.x * c - q.y * s), y: oy + (q.x * s + q.y * c) }))];
}

/** 길을 따라 d만큼 간 곳. 마지막 점을 지나면 마지막 방향으로 계속 */
export function alongPath(pts: XY[], d: number): XY {
  let lastDir: XY | null = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < EPS) continue;
    lastDir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    if (d <= len) return { x: a.x + lastDir.x * d, y: a.y + lastDir.y * d };
    d -= len;
  }
  const end = pts[pts.length - 1];
  const dir = lastDir ?? { x: 0, y: 0 };
  return { x: end.x + dir.x * d, y: end.y + dir.y * d };
}

/** 길의 마지막 방향 (단위 벡터). 길이가 없으면 null */
export function lastDirection(pts: XY[]): XY | null {
  for (let i = pts.length - 1; i > 0; i--) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (len > EPS) return { x: (pts[i].x - pts[i - 1].x) / len, y: (pts[i].y - pts[i - 1].y) / len };
  }
  return null;
}

/** 더한 상자·빈 칸 하나를 아레나 직사각형으로 (anchor: 기준점 x) */
export function pieceRect(pc: RangePiece, anchor: number, facing: -1 | 1): Rect {
  const a = anchor + facing * pc.from;
  const b = anchor + facing * pc.to;
  return { kind: 'rect', x: Math.min(a, b), y: Math.min(pc.bottom, pc.top), w: Math.abs(b - a), h: Math.abs(pc.top - pc.bottom) };
}

/** 더한 상자·빈 칸의 기준점: 찌르기·휘두르기는 보스 몸 앞쪽, 범위는 범위 가운데 */
export function pieceAnchor(p: Pattern, snap: Pick<Snapshot, 'facing' | 'targetX'>, ctx: Pick<SimContext, 'bossHomeX'>): number {
  const f = snap.facing;
  if (p.shape === 'area') return (str(p, 'at', 'player') === 'player' ? snap.targetX : ctx.bossHomeX) + f * num(p, 'shift', 0);
  return ctx.bossHomeX + (f * BOSS_W) / 2;
}

/** 기본 판정에 더한 상자를 붙이고, 모두에 빈 칸을 건다 */
function withPieces(p: Pattern, out: Hazard[], key: string, phase: Hazard['phase'], base: Shape, anchor: number, f: -1 | 1): Hazard[] {
  const cuts = (p.cuts ?? []).map((c) => pieceRect(c, anchor, f));
  const add = (shape: Shape) => out.push(cuts.length ? { key, phase, shape, cuts } : { key, phase, shape });
  add(base);
  for (const e of p.extras ?? []) add(pieceRect(e, anchor, f));
  return out;
}

/** 이 패턴이 시작 후 rel ms일 때 위험한 범위 (전조는 윤곽, 공격은 판정) */
export function patternHazards(p: Pattern, snap: Snapshot, rel: number, ctx: SimContext): Hazard[] {
  const T = p.telegraphMs;
  const A = p.activeMs;
  const phase: Hazard['phase'] | null = rel < 0 ? null : rel < T ? 'telegraph' : rel < T + A ? 'active' : null;
  const f = snap.facing;
  const bx = ctx.bossHomeX;
  const front = bx + (f * BOSS_W) / 2;
  const key = String(snap.slot);
  const out: Hazard[] = [];

  switch (p.shape) {
    case 'projectile': {
      if (p.bullets?.length) {
        const W = ctx.arena.width;
        const H = ctx.arena.height;
        p.bullets.forEach((b, k) => {
          const pts = bulletPath(b, snap, ctx);
          if (rel >= 0 && rel < T) {
            for (let i = 1; i < pts.length; i++) out.push({ key, phase: 'telegraph', shape: { kind: 'line', x1: pts[i - 1].x, y1: pts[i - 1].y, x2: pts[i].x, y2: pts[i].y } });
          }
          const emit = T + b.delayMs;
          if (rel < emit) return;
          const q = alongPath(pts, (b.speed * (rel - emit)) / 1000);
          const r = b.radius;
          if (q.x < -r || q.x > W + r || q.y < -r || q.y > H + r) return;
          out.push({ key: `${snap.slot}:${k}`, phase: 'active', shape: { kind: 'circle', cx: q.x, cy: q.y, r } });
        });
        return out;
      }
      const angles = bulletAngles(p, snap);
      const speed = num(p, 'speed', 400);
      const radius = num(p, 'radius', 8);
      const interval = num(p, 'intervalMs', 0);
      if (rel >= 0 && rel < T) for (const a of angles) out.push({ key, phase: 'telegraph', shape: { kind: 'line', x1: bx, y1: MUZZLE_Y, x2: bx + Math.cos(a) * 140, y2: MUZZLE_Y + Math.sin(a) * 140 } });
      angles.forEach((a, k) => {
        const emit = T + k * interval;
        if (rel < emit) return;
        const d = (speed * (rel - emit)) / 1000;
        const cx = bx + Math.cos(a) * d;
        const cy = MUZZLE_Y + Math.sin(a) * d;
        if (cx < -radius || cx > ctx.arena.width + radius || cy < -radius || cy > ctx.arena.height + radius) return;
        out.push({ key: `${snap.slot}:${k}`, phase: 'active', shape: { kind: 'circle', cx, cy, r: radius } });
      });
      return out;
    }
    case 'arc': {
      if (!phase) return out;
      const facing = str(p, 'direction', 'player') === 'player' ? f : -1;
      const half = (num(p, 'angleDeg', 120) * Math.PI) / 360;
      // 기울기: 보는 쪽에서 위로 + (2026-12-01)
      const tilt = (num(p, 'tiltDeg', 0) * Math.PI) / 180;
      const inner = num(p, 'innerRadius', 0);
      const sector: Sector = { kind: 'sector', cx: bx, cy: num(p, 'centerY', ARC_Y), r: num(p, 'radius', 140), mid: facing > 0 ? tilt : Math.PI - tilt, half };
      if (inner > 0) sector.inner = inner;
      return withPieces(p, out, key, phase, sector, pieceAnchor(p, snap, ctx), f);
    }
    case 'thrust': {
      if (!phase) return out;
      const len = num(p, 'length', 220);
      const w = num(p, 'width', 40);
      // 보스 몸 앞에서 offset만큼 떨어져 시작, 가운데 높이 centerY (2026-12-01)
      const off = num(p, 'offset', 0);
      const cy = num(p, 'centerY', THRUST_Y);
      return withPieces(p, out, key, phase, { kind: 'rect', x: f > 0 ? front + off : front - off - len, y: cy - w / 2, w: len, h: w }, pieceAnchor(p, snap, ctx), f);
    }
    case 'area': {
      if (!phase) return out;
      const size = num(p, 'size', 160);
      // 기준(플레이어 발밑·보스) + 보스가 보는 쪽으로 shift (2026-12-01)
      const cx = (str(p, 'at', 'player') === 'player' ? snap.targetX : bx) + f * num(p, 'shift', 0);
      const inner = num(p, 'innerRadius', 0);
      let shape: Shape;
      if (str(p, 'form', 'rect') === 'circle') {
        const c: Circle = { kind: 'circle', cx, cy: 0, r: size / 2 };
        if (inner > 0) c.inner = inner;
        shape = c;
      } else shape = { kind: 'rect', x: cx - size / 2, y: 0, w: size, h: num(p, 'height', size * 0.8) };
      return withPieces(p, out, key, phase, shape, cx, f);
    }
    case 'dash': {
      if (!phase) return out;
      const w = num(p, 'width', BOSS_W);
      const h = num(p, 'height', BOSS_H);
      const dist = num(p, 'distance', 300) * f;
      if (phase === 'telegraph') {
        const x0 = Math.min(bx, bx + dist) - w / 2;
        out.push({ key, phase, shape: { kind: 'rect', x: x0, y: 0, w: Math.abs(dist) + w, h } });
      } else {
        const x = bossXAt(p, snap, rel, ctx);
        out.push({ key, phase, shape: { kind: 'rect', x: x - w / 2, y: 0, w, h } });
      }
      return out;
    }
  }
}

/** 이 패턴의 위험이 남아 있는 시간 (탄은 날아가는 동안) */
export function lifetimeMs(p: Pattern, ctx: SimContext) {
  if (p.shape !== 'projectile') return cycleOf(p);
  if (p.bullets?.length) return p.telegraphMs + flightMs(p, ctx);
  return p.telegraphMs + Math.max(0, num(p, 'count', 1) - 1) * num(p, 'intervalMs', 0) + flightMs(p, ctx);
}

// ───────────── 상태와 스텝 ─────────────

export type PlayerState = {
  x: number;
  y: number;
  facing: -1 | 1;
  jumpStart: number | null;
  dodgeStart: number | null;
  dodgeDir: -1 | 1;
  dodgeReadyAt: number;
  hp: number;
  hits: number;
  damage: number;
};

export type SimState = { t: number; player: PlayerState; slot: number; snapshots: Snapshot[]; hitKeys: string[] };

/** 이번 스텝의 조작. jump·dodge는 이번 스텝에 눌렀을 때만 true */
export type SimInput = { left: boolean; right: boolean; jump: boolean; dodge: boolean };
export const NO_INPUT: SimInput = { left: false, right: false, jump: false, dodge: false };

export const playerRect = (p: Pick<PlayerState, 'x' | 'y'>, ctx: SimContext): Rect => ({ kind: 'rect', x: p.x - ctx.player.width / 2, y: p.y, w: ctx.player.width, h: ctx.player.height });

export function snapshotFor(slot: Slot, player: Pick<PlayerState, 'x' | 'y'>, ctx: SimContext): Snapshot {
  const facing: -1 | 1 = player.x < ctx.bossHomeX ? -1 : 1;
  const targetY = player.y + ctx.player.height / 2;
  const aim = Math.atan2(targetY - MUZZLE_Y, player.x - ctx.bossHomeX);
  return { slot: slot.index, patternId: slot.patternId, start: slot.start, facing, targetX: player.x, targetY, aim };
}

export function initState(ctx: SimContext): SimState {
  const player: PlayerState = { x: ctx.playerStartX, y: 0, facing: 1, jumpStart: null, dodgeStart: null, dodgeDir: 1, dodgeReadyAt: 0, hp: ctx.player.maxHp, hits: 0, damage: 0 };
  const first = ctx.slots[0];
  return { t: 0, player, slot: first ? 0 : -1, snapshots: first ? [snapshotFor(first, player, ctx)] : [], hitKeys: [] };
}

export const isInvulnerable = (p: PlayerState, t: number, ctx: SimContext) => p.dodgeStart !== null && t - p.dodgeStart < ctx.player.dodge.iframeMs;

/** 1/60초 고정 스텝: (상태, 조작) → 다음 상태. 입력 상태는 바꾸지 않는다. */
export function stepSim(state: SimState, input: SimInput, ctx: SimContext): SimState {
  const t0 = state.t;
  const t1 = t0 + DT;
  const cfg = ctx.player;
  const p: PlayerState = { ...state.player };

  const ctl = ctx.control;
  // 회피(구르기): 쿨다운이 끝났으면 시작. 방향은 누르고 있는 쪽, 없으면 바라보는 쪽
  if (p.dodgeStart !== null && t0 - p.dodgeStart >= cfg.dodge.durationMs) p.dodgeStart = null;
  if (input.dodge && ctl.dodge && p.dodgeStart === null && t0 >= p.dodgeReadyAt) {
    p.dodgeStart = t0;
    p.dodgeDir = input.right && !input.left ? 1 : input.left && !input.right ? -1 : p.facing;
    p.dodgeReadyAt = t0 + cfg.dodge.cooldownMs;
  }
  // 점프: 땅에 있을 때만
  if (input.jump && ctl.jump && p.jumpStart === null) p.jumpStart = t0;

  // 좌우 이동 (구르는 동안은 구르기 속도). 조작 범위 밖으로는 못 가고, 보스 몸이 막으면 보스를 지나가지 못한다
  const dir = ctl.walk ? (input.right ? 1 : 0) - (input.left ? 1 : 0) : 0;
  if (dir) p.facing = dir > 0 ? 1 : -1;
  const dx = p.dodgeStart !== null && cfg.dodge.durationMs > 0 ? (p.dodgeDir * cfg.dodge.distance * DT) / cfg.dodge.durationMs : (dir * cfg.speed * DT) / 1000;
  const { lo, hi } = movableSpan(ctx);
  p.x = Math.min(hi, Math.max(lo, p.x + dx));
  if (ctl.bossBlocks) {
    const leftSide = state.player.x <= bossXNow(state, ctx);
    const edge = bossEdge(ctx, bossXNow({ t: t1, slot: state.slot, snapshots: state.snapshots }, ctx), leftSide);
    p.x = Math.min(hi, Math.max(lo, leftSide ? Math.min(p.x, edge) : Math.max(p.x, edge)));
  }

  // 점프 높이: 체공 시간 동안 포물선
  if (p.jumpStart !== null) {
    const s = cfg.jump.durationMs > 0 ? (t1 - p.jumpStart) / cfg.jump.durationMs : 1;
    if (s >= 1) {
      p.y = 0;
      p.jumpStart = null;
    } else p.y = 4 * cfg.jump.height * s * (1 - s);
  }

  // 패턴 진행: 새 패턴이 시작되면 그 순간 플레이어 위치를 찍어 둔다
  let slot = state.slot;
  let snapshots = state.snapshots;
  while (slot + 1 < ctx.slots.length && ctx.slots[slot + 1].start <= t1) {
    slot++;
    snapshots = [...snapshots, snapshotFor(ctx.slots[slot], p, ctx)];
  }
  snapshots = snapshots.filter((s) => {
    const pat = ctx.patterns.get(s.patternId);
    return pat && t1 - s.start < lifetimeMs(pat, ctx);
  });

  // 피격: 회피 무적이 아니면, 아직 맞지 않은 판정마다 한 번
  let hitKeys = state.hitKeys;
  if (!isInvulnerable(p, t1, ctx)) {
    const body = playerRect(p, ctx);
    for (const s of snapshots) {
      const pat = ctx.patterns.get(s.patternId)!;
      for (const h of patternHazards(pat, s, t1 - s.start, ctx)) {
        if (h.phase !== 'active' || hitKeys.includes(h.key) || !hazardHits(h, body)) continue;
        hitKeys = [...hitKeys, h.key];
        p.hits++;
        p.damage += pat.damage;
        p.hp = Math.max(0, p.hp - pat.damage);
      }
    }
  }
  const alive = new Set(snapshots.map((s) => String(s.slot)));
  hitKeys = hitKeys.filter((k) => alive.has(k.split(':')[0]));

  return { t: t1, player: p, slot, snapshots, hitKeys };
}

/** 지금 보스 몸 가운데 x (돌진 중이면 움직인 자리) */
export function bossXNow(s: Pick<SimState, 't' | 'slot' | 'snapshots'>, ctx: SimContext): number {
  const snap = s.snapshots.find((x) => x.slot === s.slot);
  const pat = snap ? ctx.patterns.get(snap.patternId) : undefined;
  return bossXAt(pat, snap, snap ? s.t - snap.start : 0, ctx);
}

/** 여러 스텝을 한 번에 (조작은 스텝 번호로 고른다) */
export function runSim(ctx: SimContext, steps: number, inputAt: (step: number, s: SimState) => SimInput = () => NO_INPUT, from = initState(ctx)): SimState {
  let s = from;
  for (let i = 0; i < steps; i++) s = stepSim(s, inputAt(i, s), ctx);
  return s;
}

export type Scene = {
  bossX: number;
  player: Rect;
  invulnerable: boolean;
  airborne: boolean;
  hazards: Hazard[];
  current?: { pattern: Pattern; part: '전조' | '공격' | '후딜' | '쿨다운'; slot: number };
};

/** 그리기용 장면: 보스·플레이어 위치, 전조 윤곽과 공격 판정(맞은 탄은 빼고), 지금 패턴과 구간 */
export function sceneOf(state: SimState, ctx: SimContext): Scene {
  const hit = new Set(state.hitKeys);
  const hazards = state.snapshots.flatMap((s) => patternHazards(ctx.patterns.get(s.patternId)!, s, state.t - s.start, ctx)).filter((h) => !(h.phase === 'active' && h.key.includes(':') && hit.has(h.key)));
  const curSnap = state.snapshots.find((s) => s.slot === state.slot);
  const pat = curSnap ? ctx.patterns.get(curSnap.patternId) : undefined;
  let current: Scene['current'];
  if (pat && curSnap) {
    const rel = state.t - curSnap.start;
    const part = rel < pat.telegraphMs ? '전조' : rel < pat.telegraphMs + pat.activeMs ? '공격' : rel < pat.telegraphMs + pat.activeMs + pat.recoveryMs ? '후딜' : '쿨다운';
    current = { pattern: pat, part, slot: state.slot };
  }
  return {
    bossX: bossXAt(pat, curSnap, curSnap ? state.t - curSnap.start : 0, ctx),
    player: playerRect(state.player, ctx),
    invulnerable: isInvulnerable(state.player, state.t, ctx),
    airborne: state.player.y > 0,
    hazards,
    current,
  };
}

// ───────────── 피할 수 있나 ─────────────

export type DodgeDistance = '가까움' | '중간' | '멀음';
export const DODGE_GAPS: Record<DodgeDistance, number> = { 가까움: 20, 중간: 200, 멀음: 400 };


/** 패턴 시작(전조 시작) 순간 플레이어가 한 자리에 서 있을 때의 판정 */
export type SpotCheck = {
  /** 가만히 있으면 맞나 (안 맞으면 나머지는 모두 ✓) */
  hitWhenStill: boolean;
  /** ① 전조 시작부터 한쪽으로 걸어서 피할 수 있나 */
  walk: boolean;
  /** ② 회피 무적(구르기)으로 넘길 수 있나 */
  dodge: boolean;
  /** ③ 점프로 판정 위를 넘길 수 있나 */
  jump: boolean;
};

export type SpotChecker = {
  ctx: SimContext;
  /** 플레이어 중심 x를 아레나 안으로 */
  clampX: (x: number) => number;
  /** 네 가지 모두 */
  check: (x: number) => SpotCheck;
  /** 가만히 있으면 맞나 */
  hit: (x: number) => boolean;
  /** 걸어서 피할 수 있나 */
  walk: (x: number) => boolean;
  /** 그 자리에 선 순간의 조준으로 만든 시간별 공격 판정 도형 (times[i]일 때 active[i]) */
  frames: (x: number) => { x0: number; times: number[]; active: Hazard[][] };
  /** x0에 선 플레이어가 걸어가거나 구를 때 갈 수 있는 곳으로 자르는 함수 */
  moveClamp: (x0: number) => (x: number) => number;
};

/**
 * 패턴 하나를 '패턴 시작 순간 x(플레이어 중심)에 서 있을 때'로 판정하는 함수 묶음.
 * 1/60초 간격으로 공격 판정과 겹치는지 본다. 같은 패턴으로 여러 자리를 볼 때 준비를 한 번만 한다.
 */
export function spotChecker(p: Pattern, boss: Pick<Boss, 'arena' | 'player' | 'control'>): SpotChecker {
  const ctx = makeContext(boss, [p], { kind: 'pattern', patternId: p.id }, 1);
  const cfg = boss.player;
  const horizon = p.shape === 'projectile' ? lifetimeMs(p, ctx) : p.telegraphMs + p.activeMs;
  const times: number[] = [];
  for (let t = 0; t <= horizon; t += DT) times.push(t);
  const starts = times.filter((_, i) => i % 2 === 0);
  // 조작 범위: 갈 수 있는 가로 범위, 보스 몸이 막으면 처음 선 쪽에 머묾, 쓸 수 있는 조작
  const ctl = ctx.control;
  const { lo, hi } = movableSpan(ctx);
  const clampX = (x: number) => Math.min(hi, Math.max(lo, x));
  const moveClamp = (x0: number) => {
    if (!ctl.bossBlocks) return clampX;
    const leftSide = x0 <= ctx.bossHomeX;
    const edge = bossEdge(ctx, ctx.bossHomeX, leftSide);
    return (x: number) => clampX(leftSide ? Math.min(x, edge) : Math.max(x, edge));
  };

  /** 그 자리에 선 순간의 조준으로, 시간마다 공격 판정 도형을 한 번만 만든다 */
  const prepare = (x: number) => {
    const x0 = moveClamp(clampX(x))(clampX(x));
    const snap = snapshotFor({ index: 0, patternId: p.id, start: 0, end: 1 }, { x: x0, y: 0 }, ctx);
    const active = times.map((t) => patternHazards(p, snap, t, ctx).filter((h) => h.phase === 'active'));
    const hitAt = (px: number, py: number, i: number) => {
      const hs = active[i];
      if (!hs.length) return false;
      const body = playerRect({ x: px, y: py }, ctx);
      return hs.some((h) => hazardHits(h, body));
    };
    return { x0, hitAt, active };
  };
  const stillHit = (x0: number, hitAt: (x: number, y: number, i: number) => boolean) => times.some((_, i) => hitAt(x0, 0, i));
  const walkOk = (x0: number, hitAt: (x: number, y: number, i: number) => boolean) => {
    if (!ctl.walk) return false;
    const mc = moveClamp(x0);
    return ([-1, 1] as const).some((d) => times.every((t, i) => !hitAt(mc(x0 + (d * cfg.speed * t) / 1000), 0, i)));
  };

  const check = (x: number): SpotCheck => {
    const { x0, hitAt, active } = prepare(x);
    if (!stillHit(x0, hitAt)) return { hitWhenStill: false, walk: true, dodge: true, jump: true };
    const walk = walkOk(x0, hitAt);
    // 구르기·점프로 몸이 닿을 수 있는 띠와 겹치는 순간만 본다 (탄막처럼 판정이 오래 남을 때 빨라짐)
    const reach = Math.abs(cfg.dodge.distance);
    const band: Rect = { kind: 'rect', x: x0 - reach - cfg.width / 2, y: 0, w: 2 * reach + cfg.width, h: cfg.height + Math.max(0, cfg.jump.height) };
    const near = times.flatMap((_, i) => (active[i].some((h) => overlaps(h.shape, band)) ? [i] : []));
    const lastNear = near.length ? times[near[near.length - 1]] : -1;
    const useful = starts.filter((s) => s <= lastNear);
    const mc = moveClamp(x0);
    const dodge = ctl.dodge && ([-1, 1] as const).some((d) =>
      useful.some((s) =>
        near.every((i) => {
          const t = times[i];
          if (t >= s && t < s + cfg.dodge.iframeMs) return true;
          const k = t < s ? 0 : Math.min(1, (t - s) / Math.max(1, cfg.dodge.durationMs));
          return !hitAt(mc(x0 + d * cfg.dodge.distance * k), 0, i);
        }),
      ),
    );
    const jump = ctl.jump && useful.some((s) =>
      near.every((i) => {
        const k = (times[i] - s) / Math.max(1, cfg.jump.durationMs);
        const y = k > 0 && k < 1 ? 4 * cfg.jump.height * k * (1 - k) : 0;
        return !hitAt(x0, y, i);
      }),
    );
    return { hitWhenStill: true, walk, dodge, jump };
  };

  return {
    ctx,
    clampX,
    check,
    hit: (x) => {
      const { x0, hitAt } = prepare(x);
      return stillHit(x0, hitAt);
    },
    walk: (x) => {
      const { x0, hitAt } = prepare(x);
      return !stillHit(x0, hitAt) || walkOk(x0, hitAt);
    },
    frames: (x) => {
      const { x0, active } = prepare(x);
      return { x0, times, active };
    },
    moveClamp,
  };
}

export type DodgeCheck = SpotCheck & {
  distance: DodgeDistance;
  /** 보스 몸 앞쪽과 플레이어 몸 사이 가로 거리 */
  gapPx: number;
};

/**
 * 패턴 하나를 가까움·중간·멀음 거리에서 기하 계산으로 판정한다.
 * 패턴 시작(전조 시작) 순간 플레이어가 그 자리에 서 있다고 보고, 1/60초 간격으로 위험 범위와 겹치는지 본다.
 */
export function dodgeCheck(p: Pattern, boss: Pick<Boss, 'arena' | 'player' | 'control'>): DodgeCheck[] {
  const sc = spotChecker(p, boss);
  const front = sc.ctx.bossHomeX - BOSS_W / 2;
  return (Object.keys(DODGE_GAPS) as DodgeDistance[]).map((distance) => {
    const gapPx = DODGE_GAPS[distance];
    return { distance, gapPx, ...sc.check(front - gapPx - boss.player.width / 2) };
  });
}
