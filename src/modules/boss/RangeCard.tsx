// 범위 편집 · 분석 (SPEC 모듈 E '범위 편집과 분석', 2026-12-01 추가).
// 정지 화면에서 판정 범위를 끌어 정하고, 같은 카드에서 시전(전조) 같은 세부 값을 고치며, 바닥 자리별 분석을 본다.
// 계산은 src/core/boss/range.ts, 여기서는 그리기와 끌기만 한다.
import { useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import {
  BOSS_H,
  BOSS_W,
  SHAPE_LABELS,
  SPOT_LABELS,
  PIECE_LABELS,
  activeBounds,
  addBend,
  boxFields,
  bulletHandles,
  bulletToward,
  bulletsFromParams,
  describeExtent,
  describeSpan,
  dragHandle,
  dragPieceEdge,
  drawBox,
  drawPiece,
  effectiveParams,
  fieldsToParams,
  inspectSpot,
  moveBulletOrigin,
  moveBulletPoint,
  movePiece,
  moveRangeAll,
  movable,
  newBullet,
  pieceHandles,
  num,
  patternPressure,
  patternWarnings,
  rangeDrawing,
  rangeHandles,
  rangeReadout,
  rangeScene,
  rangeWarnings,
  removeBend,
  scanRange,
  setWarningMark,
  supportsPieces,
  type BoxFields,
  type HandleKey,
  type PieceKind,
  type Point,
  type PressureSettings,
  type Shape,
  type SpotKind,
} from '../../core/boss';
import { PATTERN_COUNTERS, type Boss, type Bullet, type Pattern, type Phase, type RangePiece } from '../../db/types';
import { newId } from '../../db/repo';
import { confirmDialog } from '../../shared/dialogs';
import { Button, Card, Select } from '../../shared/ui';
import { NumberField, ShapeParamFields, TimingBar, WarningList } from './parts';

type BossLike = Pick<Boss, 'arena' | 'player' | 'control'>;

const KIND_COLOR: Record<SpotKind, string> = { safe: '#e7e5e4', walk: '#14b8a6', other: '#f59e0b', none: '#dc2626' };
const KINDS: SpotKind[] = ['safe', 'walk', 'other', 'none'];
/** 바닥과 띠 사이 (보스 앞 거리 눈금 글자가 들어간다) */
const STRIP_GAP = 22;
const STRIP_H = 16;
const GRID = 50;
const UNITS = [1, 5, 10, 25];
/** 방향키 한 번에 손잡이를 움직이는 거리(아레나 px). 각도 손잡이는 반지름 130px에서 약 5° */
const NUDGE: Partial<Record<HandleKey, number>> = { angle: 12, direction: 12, spread: 12 };

/** 분석에 쓰는 값만 (이름·대사·경고 처리가 바뀌어도 다시 계산하지 않게) */
const analysisKey = (p: Pattern) => JSON.stringify([p.id, p.shape, p.telegraphMs, p.activeMs, p.recoveryMs, p.cooldownMs, p.counter, p.params, p.extras, p.cuts, p.bullets]);

export function RangeCard({ boss, phase, settings, onChange }: { boss: BossLike; phase: Phase; settings: PressureSettings; onChange: (patch: Partial<Phase>) => void }) {
  const [selId, setSelId] = useState(phase.patterns[0]?.id ?? '');
  const [unit, setUnit] = useState(5);
  const pattern = phase.patterns.find((x) => x.id === selId) ?? phase.patterns[0];
  if (!pattern) return null;
  const upd = (patch: Partial<Pattern>) => onChange({ patterns: phase.patterns.map((x) => (x.id === pattern.id ? { ...x, ...patch } : x)) });
  return (
    <Card
      title={`범위 편집 · 분석 — ${phase.name}`}
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <Select aria-label="범위를 볼 패턴" className="!w-48 !py-1" value={pattern.id} onChange={(e) => setSelId(e.target.value)}>
            {phase.patterns.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({SHAPE_LABELS[p.shape]})
              </option>
            ))}
          </Select>
          <label className="flex items-center gap-1 text-xs text-stone-600">
            끌기 단위
            <Select aria-label="끌기 단위" className="!w-20 !py-1" value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}px
                </option>
              ))}
            </Select>
          </label>
        </span>
      }
    >
      <RangeEditor key={pattern.id} boss={boss} pattern={pattern} settings={settings} unit={unit} onChange={upd} />
    </Card>
  );
}

type Drag =
  | { kind: 'handle'; key: HandleKey }
  | { kind: 'dummy'; offset: number }
  | { kind: 'draw'; from: Point; moved: boolean }
  | { kind: 'move'; from: Point; start: Pattern }
  | { kind: 'pieceEdge'; piece: PieceKind; id: string; key: 'left' | 'right' | 'top' | 'bottom' }
  | { kind: 'pieceMove'; piece: PieceKind; id: string; from: Point; start: RangePiece }
  | { kind: 'pieceDraw'; piece: PieceKind; id: string; from: Point; moved: boolean }
  | { kind: 'bulletPt'; index: number; key: 'origin' | number }
  | { kind: 'bulletDraw'; id: string; from: Point; moved: boolean; template: Bullet };

type DrawMode = 'base' | PieceKind;

function RangeEditor({ boss, pattern, settings, unit, onChange }: { boss: BossLike; pattern: Pattern; settings: PressureSettings; unit: number; onChange: (patch: Partial<Pattern>) => void }) {
  const W = boss.arena.width;
  const H = boss.arena.height;
  const [dummyX, setDummyX] = useState(160);
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<DrawMode>('base');
  const [selPiece, setSelPiece] = useState<{ piece: PieceKind; id: string } | null>(null);
  const [selBullet, setSelBullet] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipId = useId();
  const maskId = useId();
  const drag = useRef<Drag | null>(null);
  /** 끄는 동안에는 끌기 시작할 때의 패턴으로 바닥 전체 분석을 둔다 (놓으면 다시 계산) */
  const frozen = useRef<Pattern>(pattern);

  const bossKey = JSON.stringify([boss.arena, boss.player, boss.control]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bossLike = useMemo<BossLike>(() => ({ arena: boss.arena, player: boss.player, control: boss.control }), [bossKey]);
  const { ctx, snap, dummyX: dx } = rangeScene(pattern, bossLike, dummyX);
  const drawing = rangeDrawing(pattern, ctx, snap);
  const bullets = pattern.shape === 'projectile' ? pattern.bullets : undefined;
  const custom = !!bullets?.length;
  const curBullet = custom ? bullets![Math.min(selBullet, bullets!.length - 1)] : undefined;
  const curBulletIndex = custom ? Math.min(selBullet, bullets!.length - 1) : -1;
  const handles = custom ? [] : rangeHandles(pattern, ctx, snap);
  const pieces = supportsPieces(pattern);
  const drawMode: DrawMode = pieces ? mode : 'base';
  const selPc = selPiece ? (pattern[selPiece.piece] ?? []).find((x) => x.id === selPiece.id) : undefined;
  const front = ctx.bossHomeX + (snap.facing * BOSS_W) / 2;
  const ticks: number[] = [];
  for (let d = 0; front + snap.facing * d >= 0 && front + snap.facing * d <= W; d += GRID) ticks.push(d);
  const readout = rangeReadout(pattern, ctx, snap);
  const fields = boxFields(pattern, ctx, snap);
  const setField = (k: keyof BoxFields, n: number) => fields && setParams(fieldsToParams(pattern, { ...fields, [k]: n }, ctx, snap));
  const shown = { ...pattern, params: effectiveParams(pattern) };

  // 바닥 전체 분석(무거움): 끄는 중이면 멈춰 두고, 숫자를 고칠 때는 화면이 먼저 바뀌게 미룬다
  const scanTarget = useDeferredValue(dragging ? frozen.current : pattern);
  const scanKey = analysisKey(scanTarget);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scan = useMemo(() => scanRange(scanTarget, bossLike), [scanKey, bossLike]);
  const stale = scanKey !== analysisKey(pattern);

  // 더미 한 자리(가벼움): 바로 계산
  const liveKey = analysisKey(pattern);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spot = useMemo(() => inspectSpot(pattern, bossLike, dx), [liveKey, bossLike, dx]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bounds = useMemo(() => activeBounds(pattern, bossLike, dx), [liveKey, bossLike, dx]);
  const press = patternPressure(pattern, boss.player.maxHp, settings);
  const warnings = [...patternWarnings(pattern, settings), ...(stale ? [] : rangeWarnings(pattern, scan, ctx))];

  // ── 값 바꾸기 ──
  const setParams = (params: Pattern['params']) => {
    if (JSON.stringify(params) !== JSON.stringify(pattern.params)) onChange({ params });
  };
  const setPieces = (piece: PieceKind, list: RangePiece[]) => onChange({ [piece]: list.length ? list : undefined } as Partial<Pattern>);
  const updPiece = (piece: PieceKind, pc: RangePiece) => {
    const list = pattern[piece] ?? [];
    setPieces(piece, list.some((x) => x.id === pc.id) ? list.map((x) => (x.id === pc.id ? pc : x)) : [...list, pc]);
  };
  const setBullets = (list: Bullet[] | undefined) => onChange({ bullets: list && list.length ? list : undefined });
  const updBullet = (i: number, b: Bullet) => bullets && setBullets(bullets.map((x, k) => (k === i ? b : x)));

  // ── 끌기 ──
  const toArena = (e: { clientX: number; clientY: number }): Point | null => {
    const m = svgRef.current?.getScreenCTM();
    if (!m) return null;
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: q.x, y: H - q.y };
  };
  const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) >= 4;
  const apply = (pt: Point) => {
    const d = drag.current;
    if (!d) return;
    switch (d.kind) {
      case 'dummy':
        setDummyX(Math.min(W - boss.player.width / 2, Math.max(boss.player.width / 2, Math.round(pt.x - d.offset))));
        return;
      case 'handle':
        setParams(dragHandle(pattern, d.key, pt, ctx, snap, unit));
        return;
      case 'move':
        onChange(moveRangeAll(d.start, { x: pt.x - d.from.x, y: pt.y - d.from.y }, ctx, snap, unit));
        return;
      case 'draw':
        // 누르고 조금이라도 끌어야 그린다 (그냥 누르면 아무것도 바뀌지 않음)
        if (!d.moved && !far(pt, d.from)) return;
        d.moved = true;
        setParams(drawBox(pattern, d.from, pt, ctx, snap, unit));
        return;
      case 'pieceEdge': {
        const pc = (pattern[d.piece] ?? []).find((x) => x.id === d.id);
        if (pc) updPiece(d.piece, dragPieceEdge(pc, d.key, pt, pattern, ctx, snap, unit));
        return;
      }
      case 'pieceMove':
        updPiece(d.piece, movePiece(d.start, { x: pt.x - d.from.x, y: pt.y - d.from.y }, pattern, ctx, snap, unit));
        return;
      case 'pieceDraw':
        if (!d.moved && !far(pt, d.from)) return;
        d.moved = true;
        updPiece(d.piece, drawPiece(d.id, pattern, d.from, pt, ctx, snap, unit));
        setSelPiece({ piece: d.piece, id: d.id });
        return;
      case 'bulletPt': {
        const b = bullets?.[d.index];
        if (b) updBullet(d.index, d.key === 'origin' ? moveBulletOrigin(b, pt, ctx, snap, unit) : moveBulletPoint(b, d.key, pt, ctx, snap, unit));
        return;
      }
      case 'bulletDraw': {
        if (!d.moved && !far(pt, d.from)) return;
        const nb = bulletToward(d.id, d.template, pt, ctx, snap, unit);
        const list = bullets ?? [];
        if (!d.moved) {
          d.moved = true;
          setBullets([...list, nb]);
          setSelBullet(list.length);
        } else setBullets(list.map((x) => (x.id === d.id ? nb : x)));
        return;
      }
    }
  };
  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const pt = toArena(e);
    if (!pt) return;
    const el = e.target as Element;
    const hk = el.closest('[data-handle]')?.getAttribute('data-handle');
    const pieceAttr = el.closest('[data-piece]')?.getAttribute('data-piece');
    const bulletAttr = el.closest('[data-bullet]')?.getAttribute('data-bullet');
    if (hk?.startsWith('piece-') && selPiece) drag.current = { kind: 'pieceEdge', piece: selPiece.piece, id: selPiece.id, key: hk.slice(6) as 'left' };
    else if (hk?.startsWith('bullet-')) drag.current = { kind: 'bulletPt', index: curBulletIndex, key: hk === 'bullet-origin' ? 'origin' : Number(hk.slice(10)) };
    else if (hk) drag.current = { kind: 'handle', key: hk as HandleKey };
    else if (el.closest('[data-dummy]')) drag.current = { kind: 'dummy', offset: pt.x - dx };
    else if (pieceAttr) {
      const [piece, id] = pieceAttr.split(':') as [PieceKind, string];
      const pc = (pattern[piece] ?? []).find((x) => x.id === id);
      setSelPiece({ piece, id });
      drag.current = pc ? { kind: 'pieceMove', piece, id, from: pt, start: pc } : null;
    } else if (bulletAttr !== null && bulletAttr !== undefined && custom) {
      setSelBullet(Number(bulletAttr));
      drag.current = null;
    } else if (custom) drag.current = { kind: 'bulletDraw', id: newId(), from: pt, moved: false, template: curBullet ?? newBullet('t') };
    else if (drawMode !== 'base') {
      setSelPiece(null);
      drag.current = { kind: 'pieceDraw', piece: drawMode, id: newId(), from: pt, moved: false };
    } else {
      setSelPiece(null);
      drag.current = !e.shiftKey && el.closest('[data-zone]') && movable(pattern) ? { kind: 'move', from: pt, start: pattern } : { kind: 'draw', from: pt, moved: false };
    }
    if (!drag.current) return;
    frozen.current = pattern;
    setDragging(true);
    svgRef.current?.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag.current) return;
    const pt = toArena(e);
    if (pt) apply(pt);
  };
  const onUp = () => {
    drag.current = null;
    setDragging(false);
  };
  const nudge = (key: HandleKey, h: Point) => (e: React.KeyboardEvent) => {
    const step = NUDGE[key] ?? Math.max(1, unit);
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const v = delta[e.key];
    if (!v) return;
    e.preventDefault();
    setParams(dragHandle(pattern, key, { x: h.x + v[0], y: h.y + v[1] }, ctx, snap, 1));
  };

  // ── 그리기 도우미 (y를 뒤집는다) ──
  const Y = (y: number) => H - y;
  const P = (x: number, y: number) => `${x} ${Y(y)}`;
  const shapeEl = (s: Shape, k: number | string, props: React.SVGProps<SVGElement>) => {
    switch (s.kind) {
      case 'rect':
        return <rect key={k} x={s.x} y={Y(s.y + s.h)} width={s.w} height={s.h} {...(props as React.SVGProps<SVGRectElement>)} />;
      case 'circle': {
        if (!s.inner) return <circle key={k} cx={s.cx} cy={Y(s.cy)} r={s.r} {...(props as React.SVGProps<SVGCircleElement>)} />;
        // 도넛: 바깥 원 + 안쪽 원 (evenodd)
        const ring = (r: number) => `M ${P(s.cx + r, s.cy)} A ${r} ${r} 0 1 0 ${P(s.cx - r, s.cy)} A ${r} ${r} 0 1 0 ${P(s.cx + r, s.cy)} Z`;
        return <path key={k} d={`${ring(s.r)} ${ring(s.inner)}`} fillRule="evenodd" {...(props as React.SVGProps<SVGPathElement>)} />;
      }
      case 'sector': {
        const a1 = s.mid - s.half;
        const a2 = s.mid + s.half;
        const at = (r: number, a: number) => P(s.cx + Math.cos(a) * r, s.cy + Math.sin(a) * r);
        const large = 2 * s.half > Math.PI ? 1 : 0;
        if (s.half >= Math.PI - 1e-6) return shapeEl({ kind: 'circle', cx: s.cx, cy: s.cy, r: s.r, inner: s.inner }, k, props);
        const d = s.inner
          ? `M ${at(s.r, a1)} A ${s.r} ${s.r} 0 ${large} 0 ${at(s.r, a2)} L ${at(s.inner, a2)} A ${s.inner} ${s.inner} 0 ${large} 1 ${at(s.inner, a1)} Z`
          : `M ${P(s.cx, s.cy)} L ${at(s.r, a1)} A ${s.r} ${s.r} 0 ${large} 0 ${at(s.r, a2)} Z`;
        return <path key={k} d={d} {...(props as React.SVGProps<SVGPathElement>)} />;
      }
      case 'line':
        return <line key={k} x1={s.x1} y1={Y(s.y1)} x2={s.x2} y2={Y(s.y2)} {...(props as React.SVGProps<SVGLineElement>)} />;
    }
  };
  const rectEl = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x, y: Y(r.y + r.h), width: r.w, height: r.h });

  const cycle = pattern.telegraphMs + pattern.activeMs + pattern.recoveryMs + pattern.cooldownMs;
  const scale = Math.max(2000, Math.ceil((cycle * 1.15) / 500) * 500);
  const counts = Object.fromEntries(KINDS.map((k) => [k, scan.spots.filter((s) => s.kind === k).length])) as Record<SpotKind, number>;
  const pct = (n: number) => `${Math.round((100 * n) / Math.max(1, scan.spots.length))}%`;
  const mark = (ok: boolean) => (ok ? <span className="text-teal-700">✓</span> : <span className="text-red-700">✗</span>);
  const cfg = boss.player;
  const isProjectile = pattern.shape === 'projectile';
  const pieceUnit = pattern.shape === 'area' ? '범위 가운데에서 보는 쪽으로' : '보스 앞';
  const bulletHs = curBullet ? bulletHandles(curBullet, ctx, snap) : [];

  const toCustom = () => {
    setBullets(bulletsFromParams(pattern, snap, newId));
    setSelBullet(0);
  };
  const toParams = async () => {
    if (await confirmDialog({ title: '한꺼번에 값으로 되돌리기', message: `탄 ${bullets?.length ?? 0}발을 하나하나 고친 내용(방향·속도·발사 시각·꺾는 점)이 지워지고, 탄 수·퍼짐·조준 값으로 돌아가요.`, confirmLabel: '되돌리기', danger: true })) setBullets(undefined);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          {pieces && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="끌어서 그릴 것" data-testid="draw-mode">
              <span className="text-stone-600">끌어서 그리기:</span>
              {(
                [
                  ['base', '범위'],
                  ['extras', '+ 상자 더하기 (꺾인 모양)'],
                  ['cuts', '빈 칸 (안전한 곳)'],
                ] as [DrawMode, string][]
              ).map(([m, label]) => (
                <Button key={m} size="sm" variant={drawMode === m ? 'primary' : 'secondary'} aria-pressed={drawMode === m} onClick={() => setMode(m)}>
                  {label}
                </Button>
              ))}
            </div>
          )}
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H + STRIP_GAP + STRIP_H + 2}`}
            className="block w-full cursor-crosshair touch-none rounded-md bg-stone-50 select-none"
            role="application"
            aria-label="범위 편집 화면: 빈 곳을 끌면 범위가 그려져요"
            data-testid="range-stage"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={0} y={0} width={W} height={H} />
              </clipPath>
              <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
                <rect x={0} y={0} width={W} height={H} fill="white" />
                {drawing.cuts.map((c) => <rect key={c.id} {...rectEl(c.rect)} fill="black" />)}
              </mask>
            </defs>
            {/* 눈금: 보스 앞 거리(보는 쪽)와 바닥에서 높이, 50px마다 */}
            <g pointerEvents="none" data-testid="range-grid">
              {Array.from({ length: Math.floor(H / GRID) }, (_, k) => (k + 1) * GRID).map((y) => (
                <g key={`h${y}`}>
                  <line x1={0} y1={Y(y)} x2={W} y2={Y(y)} stroke="#e7e5e4" strokeWidth={1} />
                  <text x={4} y={Y(y) - 3} fontSize={10} fill="#a8a29e">
                    {y}
                  </text>
                </g>
              ))}
              {ticks.map((d) => (
                <g key={`v${d}`}>
                  <line x1={front + snap.facing * d} y1={0} x2={front + snap.facing * d} y2={H} stroke={d === 0 ? '#d6d3d1' : '#e7e5e4'} strokeWidth={1} />
                  {d % 100 === 0 && (
                    <text x={front + snap.facing * d} y={H + 14} fontSize={10} fill="#78716c" textAnchor="middle">
                      {d}
                    </text>
                  )}
                </g>
              ))}
            </g>
            {/* 플레이어가 갈 수 없는 곳 (조작 범위 밖) */}
            {ctx.control.minX > 0 && <rect x={0} y={0} width={ctx.control.minX} height={H} fill="rgba(120, 113, 108, 0.14)" pointerEvents="none" data-testid="out-of-range" />}
            {ctx.control.maxX < W && <rect x={ctx.control.maxX} y={0} width={W - ctx.control.maxX} height={H} fill="rgba(120, 113, 108, 0.14)" pointerEvents="none" data-testid="out-of-range" />}
            <line x1={0} y1={H} x2={W} y2={H} stroke="#d6d3d1" strokeWidth={2} />
            {/* 판정 범위 (바닥 아래와 아레나 밖은 자르고, 빈 칸은 가린다) */}
            <g clipPath={`url(#${clipId})`}>
              <g mask={drawing.cuts.length ? `url(#${maskId})` : undefined}>
                {drawing.zones.map((s, k) =>
                  shapeEl(s, k, { fill: 'rgba(220, 38, 38, 0.28)', stroke: 'rgba(153, 27, 27, 0.85)', strokeWidth: 1.5, className: movable(pattern) && drawMode === 'base' ? 'cursor-move' : undefined, ...({ 'data-zone': '1' } as object) }),
                )}
                {drawing.extras.map((x) => (
                  <rect key={x.id} {...rectEl(x.rect)} fill="rgba(220, 38, 38, 0.28)" stroke="rgba(153, 27, 27, 0.85)" strokeWidth={selPiece?.id === x.id ? 3 : 1.5} className="cursor-move" data-piece={`extras:${x.id}`} />
                ))}
              </g>
              {drawing.cuts.map((c) => (
                <rect key={c.id} {...rectEl(c.rect)} fill="transparent" stroke="#0f766e" strokeWidth={selPiece?.id === c.id ? 3 : 1.5} strokeDasharray="6 4" className="cursor-move" data-piece={`cuts:${c.id}`}>
                  <title>빈 칸</title>
                </rect>
              ))}
              {drawing.paths.map((q) => {
                const sel = custom && q.index === curBulletIndex;
                return (
                  <polyline
                    key={`b${q.index}`}
                    points={q.pts.map((t) => P(t.x, t.y)).join(' ')}
                    fill="none"
                    stroke={sel ? 'rgba(185, 28, 28, 0.55)' : 'rgba(220, 38, 38, 0.3)'}
                    strokeWidth={Math.max(custom ? 6 : 2, 2 * q.r)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={custom ? 'cursor-pointer' : undefined}
                    {...(custom ? { 'data-bullet': String(q.index) } : {})}
                  >
                    {custom && <title>{`탄 ${q.index + 1}`}</title>}
                  </polyline>
                );
              })}
            </g>
            {drawing.dashEndX !== undefined && (
              <rect x={drawing.dashEndX - BOSS_W / 2} y={Y(BOSS_H)} width={BOSS_W} height={BOSS_H} fill="none" stroke="#57534e" strokeDasharray="5 4" />
            )}
            {/* 공격 판정 테두리 (더미 자리 기준) */}
            {bounds && <rect x={bounds.x1} y={Y(bounds.y2)} width={bounds.x2 - bounds.x1} height={bounds.y2 - bounds.y1} fill="none" stroke="#78716c" strokeWidth={1} strokeDasharray="3 3" pointerEvents="none" />}
            {/* 보스 */}
            <rect x={ctx.bossHomeX - BOSS_W / 2} y={Y(BOSS_H)} width={BOSS_W} height={BOSS_H} fill="#44403c" pointerEvents="none" />
            <text x={ctx.bossHomeX} y={Y(BOSS_H) + 18} fontSize={13} fill="#fafaf9" textAnchor="middle" pointerEvents="none">
              보스
            </text>
            {/* 플레이어 더미 */}
            <g
              data-dummy="1"
              className="cursor-ew-resize"
              role="slider"
              aria-label="플레이어 자리"
              aria-valuenow={Math.round(dx)}
              tabIndex={0}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
                if (!step) return;
                e.preventDefault();
                setDummyX(Math.min(W - cfg.width / 2, Math.max(cfg.width / 2, dx + step)));
              }}
            >
              <rect x={dx - cfg.width / 2} y={Y(cfg.height)} width={cfg.width} height={cfg.height} fill="#0d9488" />
              <text x={dx} y={Y(cfg.height) - 6} fontSize={12} fill="#0f766e" textAnchor="middle">
                플레이어
              </text>
            </g>
            {/* 손잡이 */}
            {handles.map((h) => (
              <circle
                key={h.key}
                data-handle={h.key}
                cx={h.x}
                cy={Y(h.y)}
                r={9}
                fill="#ffffff"
                stroke="#292524"
                strokeWidth={2}
                className="cursor-grab focus:outline-none"
                role="slider"
                aria-label={`${h.label} 손잡이`}
                tabIndex={0}
                onKeyDown={nudge(h.key, h)}
              >
                <title>{h.label}</title>
              </circle>
            ))}
            {selPc &&
              selPiece &&
              pieceHandles(selPc, pattern, ctx, snap).map((h) => (
                <rect key={`ph-${h.key}`} data-handle={`piece-${h.key}`} x={h.x - 7} y={Y(h.y) - 7} width={14} height={14} fill="#ffffff" stroke={selPiece.piece === 'cuts' ? '#0f766e' : '#7f1d1d'} strokeWidth={2} className="cursor-grab" role="slider" aria-label={`${PIECE_LABELS[selPiece.piece]} ${{ left: '왼쪽 끝', right: '오른쪽 끝', top: '윗변', bottom: '아랫변' }[h.key]} 손잡이`} />
              ))}
            {bulletHs.map((h, i) => (
              <g key={`bh-${i}`}>
                {h.key === 'origin' ? (
                  <rect data-handle="bullet-origin" x={h.x - 8} y={Y(h.y) - 8} width={16} height={16} fill="#fef3c7" stroke="#92400e" strokeWidth={2} className="cursor-grab" role="slider" aria-label="발사 위치 손잡이" />
                ) : (
                  <circle data-handle={`bullet-pt-${h.key}`} cx={h.x} cy={Y(h.y)} r={8} fill="#ffffff" stroke="#92400e" strokeWidth={2} className="cursor-grab" role="slider" aria-label={`${h.label} 손잡이`} />
                )}
                {h.key !== 'origin' && h.key > 0 && (
                  <text x={h.x + 10} y={Y(h.y) - 8} fontSize={11} fill="#92400e" pointerEvents="none">
                    꺾임 {h.key}
                  </text>
                )}
              </g>
            ))}
            {/* 바닥 자리별 띠 */}
            <g opacity={stale ? 0.35 : 1} data-testid="range-strip">
              {scan.spots.map((s) => (
                <rect key={s.x} x={s.x - scan.stepPx / 2} y={H + STRIP_GAP} width={scan.stepPx} height={STRIP_H} fill={KIND_COLOR[s.kind]} data-kind={s.kind}>
                  <title>{`${describeSpan({ x1: s.x, x2: s.x }, ctx)}: ${SPOT_LABELS[s.kind]}`}</title>
                </rect>
              ))}
            </g>
            <path d={`M ${dx} ${H + STRIP_GAP - 1} l -5 -6 l 10 0 Z`} fill="#0f766e" pointerEvents="none" />
            {/* 지금 범위 숫자 */}
            <text x={12} y={22} fontSize={15} fontWeight={dragging ? 700 : 500} fill={dragging ? '#0f766e' : '#44403c'} pointerEvents="none" data-testid="range-readout">
              {readout}
            </text>
          </svg>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-600" data-testid="range-legend">
            <span className="font-medium text-stone-700">바닥 띠{stale ? ' (놓으면 다시 계산해요)' : ''}:</span>
            {KINDS.map((k) => (
              <span key={k} className="flex items-center gap-1">
                <span className="inline-block h-3 w-3 rounded-sm" style={{ background: KIND_COLOR[k] }} />
                {SPOT_LABELS[k]} {pct(counts[k])}
              </span>
            ))}
          </div>
          <p className="mt-1 text-xs text-stone-500">
            {custom ? (
              <>
                <b>탄 길을 누르면</b> 그 탄을 골라요. 고른 탄의 <b>네모(발사 위치)</b>와 <b>동그라미(지나가는 점)</b>를 끌어 방향과 꺾이는 곳을 정하고, 오른쪽에서 꺾는 점을 더해요. <b>빈 곳을 끌면</b> 고른 탄과 같은 곳에서 쏘는 탄이 하나 더 생겨요.
              </>
            ) : (
              <>
                <b>빈 곳을 끌면</b> 끈 상자가 그대로 {drawMode === 'base' ? '범위' : PIECE_LABELS[drawMode]}가 돼요{drawMode === 'base' ? '(찌르기·범위. 휘두르기·돌진·탄막은 끈 곳까지 닿게)' : ''}. <b>범위나 상자 안을 잡고</b> 끌면 옮겨지고(범위 위에서 새로 그리려면 Shift를 누른 채), <b>흰 손잡이</b>로 변·반지름·각도를 하나씩 맞춰요.
                {pieces && <> 위 단추로 <b>상자 더하기</b>(꺾인 모양)와 <b>빈 칸</b>(맞지 않는 곳)을 고른 뒤 끌어 그려요. 상자를 누르면 네모 손잡이가 나와요.</>}
              </>
            )}{' '}
            가는 선은 50px 눈금 — 아래 숫자는 보스 앞 거리, 왼쪽 숫자는 바닥에서 높이예요. <b>초록 플레이어</b>를 끌면 서 있는 자리가 바뀌어요. 띠는 패턴이 시작할 때 그 자리에 서 있었다면 어떻게 피하는지예요.
          </p>
        </div>

        <div className="space-y-3" data-testid="range-details">
          <div>
            <div className="mb-1 text-xs font-medium text-stone-700">시간 (막대 전체 {(scale / 1000).toFixed(1)}초)</div>
            <TimingBar pattern={pattern} scaleMs={scale} onChange={onChange} />
            <div className="mt-2 grid grid-cols-2 gap-2">
              <NumberField label="전조(시전)" unit="ms" value={pattern.telegraphMs} onChange={(n) => onChange({ telegraphMs: n })} />
              <NumberField label="공격" unit="ms" value={pattern.activeMs} onChange={(n) => onChange({ activeMs: n })} />
              <NumberField label="후딜" unit="ms" value={pattern.recoveryMs} onChange={(n) => onChange({ recoveryMs: n })} />
              <NumberField label="쿨다운" unit="ms" value={pattern.cooldownMs} onChange={(n) => onChange({ cooldownMs: n })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="피해" value={pattern.damage} onChange={(n) => onChange({ damage: n })} />
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-stone-500">대응</span>
              <Select aria-label="대응" className="!py-1" value={pattern.counter} onChange={(e) => onChange({ counter: e.target.value as Pattern['counter'] })}>
                {PATTERN_COUNTERS.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </label>
          </div>
          {fields && (
            <div data-testid="range-box-fields">
              <div className="mb-1 text-xs font-medium text-stone-700">보스 기준 범위 (숫자로 정확하게)</div>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="보스 앞 시작" unit="px" min={pattern.shape === 'thrust' ? 0 : -100000} value={fields.near} onChange={(n) => setField('near', n)} />
                <NumberField label="보스 앞 끝" unit="px" min={-100000} value={fields.far} onChange={(n) => setField('far', n)} />
                {pattern.shape === 'thrust' && <NumberField label="아래 (바닥에서)" unit="px" value={fields.bottom} onChange={(n) => setField('bottom', n)} />}
                <NumberField label="위 (바닥에서)" unit="px" value={fields.top} onChange={(n) => setField('top', n)} />
              </div>
              {pattern.shape === 'area' && <p className="mt-1 text-[11px] text-stone-500">범위는 바닥에서 솟아요. 음수(-)는 보스 몸 쪽·뒤예요.</p>}
            </div>
          )}
          {pieces &&
            (['extras', 'cuts'] as PieceKind[]).map((piece) =>
              (pattern[piece] ?? []).length ? (
                <div key={piece} data-testid={`pieces-${piece}`}>
                  <div className="mb-1 text-xs font-medium text-stone-700">
                    {PIECE_LABELS[piece]} <span className="font-normal text-stone-500">({pieceUnit} px, 바닥에서 px)</span>
                  </div>
                  <div className="space-y-2">
                    {(pattern[piece] ?? []).map((pc, i) => (
                      <div key={pc.id} className={`rounded border p-1.5 ${selPiece?.id === pc.id ? 'border-teal-600' : 'border-stone-200'}`}>
                        <div className="mb-1 flex items-center justify-between text-[11px]">
                          <button type="button" className="font-medium text-stone-700 underline-offset-2 hover:underline" onClick={() => setSelPiece({ piece, id: pc.id })}>
                            {PIECE_LABELS[piece]} {i + 1}
                          </button>
                          <button type="button" className="text-red-700 hover:underline" onClick={() => setPieces(piece, (pattern[piece] ?? []).filter((x) => x.id !== pc.id))}>
                            지우기
                          </button>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              ['from', '시작'],
                              ['to', '끝'],
                              ['bottom', '아래'],
                              ['top', '위'],
                            ] as [keyof RangePiece, string][]
                          ).map(([k, label]) => (
                            <NumberField key={k} label={label} ariaLabel={`${PIECE_LABELS[piece]} ${i + 1} ${label}`} min={k === 'from' || k === 'to' ? -100000 : 0} value={pc[k] as number} onChange={(n) => updPiece(piece, { ...pc, [k]: n })} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null,
            )}
          {isProjectile && !custom && (
            <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
              <Button size="sm" onClick={toCustom}>
                탄 하나하나 고치기
              </Button>
              <p className="mt-1">지금 값(탄 수·퍼짐·조준·간격)을 탄마다 나눠요. 그다음 탄마다 발사 위치·방향·속도·크기·발사 시각을 고치고, 중간에 꺾이는 점을 넣을 수 있어요.</p>
            </div>
          )}
          {custom && curBullet && (
            <div data-testid="bullet-editor" className="space-y-2">
              <div className="flex flex-wrap items-center gap-1">
                {bullets!.map((b, i) => (
                  <button key={b.id} type="button" onClick={() => setSelBullet(i)} aria-pressed={i === curBulletIndex} className={`rounded-full px-2 py-0.5 text-xs ${i === curBulletIndex ? 'bg-red-700 text-white' : 'bg-stone-100 text-stone-700 hover:bg-stone-200'}`}>
                    탄 {i + 1}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" onClick={() => { setBullets([...bullets!, { ...newBullet(newId()), origin: { ...curBullet.origin } }]); setSelBullet(bullets!.length); }}>+ 탄</Button>
                <Button size="sm" onClick={() => { setBullets([...bullets!, { ...structuredClone(curBullet), id: newId() }]); setSelBullet(bullets!.length); }}>복제</Button>
                <Button size="sm" variant="ghost" disabled={bullets!.length <= 1} onClick={() => { setBullets(bullets!.filter((_, k) => k !== curBulletIndex)); setSelBullet(Math.max(0, curBulletIndex - 1)); }}>이 탄 지우기</Button>
              </div>
              <div className="text-xs font-medium text-stone-700">탄 {curBulletIndex + 1}</div>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="발사 시각 (전조 뒤)" unit="ms" value={curBullet.delayMs} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, delayMs: n })} />
                <NumberField label="탄 속도" unit="px/s" value={curBullet.speed} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, speed: n })} />
                <NumberField label="탄 크기 (반지름)" unit="px" value={curBullet.radius} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, radius: n })} />
                <label className="flex items-end gap-1.5 pb-1.5 text-xs text-stone-700">
                  <input type="checkbox" checked={curBullet.aim} onChange={(e) => updBullet(curBulletIndex, { ...curBullet, aim: e.target.checked })} /> 플레이어 쪽으로 돌림
                </label>
                <NumberField label="발사 위치 (보스 가운데에서 보는 쪽)" unit="px" min={-100000} value={curBullet.origin.x} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, origin: { ...curBullet.origin, x: n } })} />
                <NumberField label="발사 높이" unit="px" value={curBullet.origin.y} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, origin: { ...curBullet.origin, y: n } })} />
              </div>
              <div>
                <div className="mb-1 text-[11px] text-stone-500">지나가는 점 (발사 위치에서 보는 쪽 +, 위 +). 첫 점이 처음 방향, 다음 점마다 꺾여요.</div>
                <div className="space-y-1">
                  {curBullet.points.map((q, i) => (
                    <div key={i} className="grid grid-cols-[3.5rem_1fr_1fr_auto] items-end gap-1">
                      <span className="pb-1.5 text-[11px] text-stone-600">{i === 0 ? '첫 방향' : `꺾임 ${i}`}</span>
                      <NumberField label={`점 ${i + 1} 앞`} min={-100000} value={q.x} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, points: curBullet.points.map((x, k) => (k === i ? { ...x, x: n } : x)) })} />
                      <NumberField label={`점 ${i + 1} 위`} min={-100000} value={q.y} onChange={(n) => updBullet(curBulletIndex, { ...curBullet, points: curBullet.points.map((x, k) => (k === i ? { ...x, y: n } : x)) })} />
                      <Button size="sm" variant="ghost" className="mb-0.5" disabled={curBullet.points.length <= 1} aria-label={`점 ${i + 1} 빼기`} onClick={() => updBullet(curBulletIndex, removeBend(curBullet, i))}>✕</Button>
                    </div>
                  ))}
                </div>
                <Button size="sm" className="mt-1" onClick={() => updBullet(curBulletIndex, addBend(curBullet))}>+ 꺾는 점</Button>
              </div>
              <Button size="sm" variant="ghost" onClick={toParams}>한꺼번에 값으로 되돌리기</Button>
            </div>
          )}
          {!custom &&
            (fields ? (
              <details>
                <summary className="cursor-pointer text-xs font-medium text-stone-600">{SHAPE_LABELS[pattern.shape]} 값 그대로 보기</summary>
                <ShapeParamFields pattern={shown} onChange={(params) => onChange({ params })} className="mt-2 grid grid-cols-2 gap-2" />
              </details>
            ) : (
              <div>
                <div className="mb-1 text-xs font-medium text-stone-700">{SHAPE_LABELS[pattern.shape]} 값</div>
                <ShapeParamFields pattern={shown} onChange={(params) => onChange({ params })} className="grid grid-cols-2 gap-2" />
              </div>
            ))}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2" data-testid="range-analysis">
        <div>
          <div className="mb-1 text-sm font-medium text-stone-700">분석 — 바닥 전체{stale ? ' (계산 전)' : ''}</div>
          <ul className={`space-y-1 text-sm ${stale ? 'text-stone-400' : 'text-stone-700'}`}>
            <li>
              판정 범위: {bounds ? `${describeExtent(bounds.x1, bounds.x2, ctx)} · 높이 ${Math.round(bounds.y1)}~${Math.round(bounds.y2)}px` : '아레나 안에 닿는 곳이 없어요'}
              {isProjectile && <span className="text-xs text-stone-500"> (탄이 날아가는 동안 전체, 지금 플레이어 자리 기준)</span>}
            </li>
            <li>
              가만히 있으면 맞는 자리 {Math.round(scan.hitPct)}% · 못 피하는 자리 {Math.round(scan.unavoidablePct)}%
              {scan.unavoidable.length > 0 && <span className="text-red-700"> ({scan.unavoidable.map((s) => describeSpan(s, ctx)).join(' · ')})</span>}
            </li>
            <li data-testid="walk-need">
              {!ctx.control.walk
                ? '걸어서: 조작 범위에서 걷기를 껐어요'
                : scan.walkNeedMs === undefined
                ? '걸어서: 닿는 자리가 없어요'
                : scan.walkNeedMs === null
                  ? '걸어서: 전조를 5초까지 늘려도 걸어서는 못 피하는 자리가 있어요'
                  : <>어디서든 걸어서 피하려면 전조가 약 <b>{scan.walkNeedMs}ms</b> 이상 — 지금 {pattern.telegraphMs}ms {pattern.telegraphMs >= scan.walkNeedMs ? <span className="text-teal-700">✓ 충분</span> : <span className="text-red-700">✗ {scan.walkNeedMs - pattern.telegraphMs}ms 모자람</span>}</>}
            </li>
            <li>
              점프: 점프 높이 {cfg.jump.height}px · 체공 {cfg.jump.durationMs}ms
              {bounds && (bounds.y1 >= cfg.height
                ? ` — 판정 아랫변 ${Math.round(bounds.y1)}px이 몸 높이 ${cfg.height}px보다 높아 서 있으면 머리 위로 지나가요`
                : bounds.y2 < cfg.jump.height
                  ? ` — 판정 윗변 ${Math.round(bounds.y2)}px보다 높이 뛸 수 있어요`
                  : ` — 판정 윗변 ${Math.round(bounds.y2)}px이 점프보다 높아 넘을 수 없어요`)}
            </li>
            <li>
              회피: 무적 {cfg.dodge.iframeMs}ms · 구르기 {cfg.dodge.distance}px
              {isProjectile
                ? custom
                  ? ` — 탄 ${bullets!.length}발 (하나하나)`
                  : ` — 탄 ${Math.floor(num(pattern, 'count', 1))}개 · 속도 ${num(pattern, 'speed', 400)}px/s`
                : cfg.dodge.iframeMs >= pattern.activeMs
                  ? ` — 무적이 공격 ${pattern.activeMs}ms보다 길어 제자리 구르기로 넘길 수 있어요`
                  : ` — 무적이 공격 ${pattern.activeMs}ms보다 짧아 구르기로 범위 밖까지 나가야 해요`}
            </li>
            <li>
              압박도(이 패턴만) <b>{press.pressure.toFixed(1)}</b> / 10 — 밀도 {press.terms.D.toFixed(2)} · 반응 {press.terms.R.toFixed(2)} · 피해 {press.terms.H.toFixed(2)} · 반격 부족 {press.terms.P.toFixed(2)}
            </li>
          </ul>
        </div>
        <div>
          <div className="mb-1 text-sm font-medium text-stone-700">플레이어 자리 — {describeSpan({ x1: dx, x2: dx }, ctx)}</div>
          <ul className="space-y-1 text-sm text-stone-700" data-testid="dummy-analysis">
            <li>
              결과: <b style={{ color: spot.kind === 'safe' ? '#57534e' : KIND_COLOR[spot.kind] }}>{SPOT_LABELS[spot.kind]}</b>
            </li>
            <li>가만히 있으면: {spot.hitWhenStill ? <span className="text-red-700">맞음</span> : <span className="text-teal-700">안 맞음</span>}</li>
            {spot.hitWhenStill && (
              <>
                <li>
                  걸어서 {mark(spot.walk)}
                  <span className="text-xs text-stone-500">
                    {' '}
                    {spot.walkNeedMs === null ? '(전조를 5초로 늘려도 못 피함)' : spot.walkNeedMs !== undefined ? `(필요한 전조 약 ${spot.walkNeedMs}ms · 지금 ${pattern.telegraphMs}ms)` : ''}
                  </span>
                </li>
                <li>회피 {mark(spot.dodge)} · 점프 {mark(spot.jump)}</li>
              </>
            )}
          </ul>
          <WarningList className="mt-3" warnings={warnings} onMark={(kind, m) => onChange(setWarningMark(pattern, kind, m))} />
        </div>
      </div>
    </div>
  );
}
