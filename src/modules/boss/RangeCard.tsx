// 범위 편집 · 분석 (SPEC 모듈 E '범위 편집과 분석', 2026-12-01 추가).
// 정지 화면에서 판정 범위를 끌어 정하고, 같은 카드에서 시전(전조) 같은 세부 값을 고치며, 바닥 자리별 분석을 본다.
// 계산은 src/core/boss/range.ts, 여기서는 그리기와 끌기만 한다.
import { useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import {
  BOSS_H,
  BOSS_W,
  SHAPE_LABELS,
  SPOT_LABELS,
  activeBounds,
  boxFields,
  describeExtent,
  describeSpan,
  dragHandle,
  drawBox,
  effectiveParams,
  fieldsToParams,
  inspectSpot,
  moveRange,
  movable,
  num,
  patternPressure,
  patternWarnings,
  rangeDrawing,
  rangeHandles,
  rangeReadout,
  rangeScene,
  rangeWarnings,
  scanRange,
  setWarningMark,
  type BoxFields,
  type HandleKey,
  type Point,
  type PressureSettings,
  type Shape,
  type SpotKind,
} from '../../core/boss';
import { PATTERN_COUNTERS, type Boss, type Pattern, type Phase } from '../../db/types';
import { Card, Select } from '../../shared/ui';
import { NumberField, ShapeParamFields, TimingBar, WarningList } from './parts';

type BossLike = Pick<Boss, 'arena' | 'player'>;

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
const analysisKey = (p: Pattern) => JSON.stringify([p.id, p.shape, p.telegraphMs, p.activeMs, p.recoveryMs, p.cooldownMs, p.counter, p.params]);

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

function RangeEditor({ boss, pattern, settings, unit, onChange }: { boss: BossLike; pattern: Pattern; settings: PressureSettings; unit: number; onChange: (patch: Partial<Pattern>) => void }) {
  const W = boss.arena.width;
  const H = boss.arena.height;
  const [dummyX, setDummyX] = useState(160);
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipId = useId();
  const drag = useRef<
    { kind: 'handle'; key: HandleKey } | { kind: 'dummy'; offset: number } | { kind: 'draw'; from: Point; moved: boolean } | { kind: 'move'; from: Point; start: Pattern } | null
  >(null);
  /** 끄는 동안에는 끌기 시작할 때의 패턴으로 바닥 전체 분석을 둔다 (놓으면 다시 계산) */
  const frozen = useRef<Pattern>(pattern);

  const bossKey = JSON.stringify([boss.arena, boss.player]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bossLike = useMemo<BossLike>(() => ({ arena: boss.arena, player: boss.player }), [bossKey]);
  const { ctx, snap, dummyX: dx } = rangeScene(pattern, bossLike, dummyX);
  const drawing = rangeDrawing(pattern, ctx, snap);
  const handles = rangeHandles(pattern, ctx, snap);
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

  // ── 끌기 ──
  const toArena = (e: { clientX: number; clientY: number }): Point | null => {
    const m = svgRef.current?.getScreenCTM();
    if (!m) return null;
    const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: q.x, y: H - q.y };
  };
  const setParams = (params: Pattern['params']) => {
    if (JSON.stringify(params) !== JSON.stringify(pattern.params)) onChange({ params });
  };
  const apply = (pt: Point) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'dummy') setDummyX(Math.min(W - boss.player.width / 2, Math.max(boss.player.width / 2, Math.round(pt.x - d.offset))));
    else if (d.kind === 'handle') setParams(dragHandle(pattern, d.key, pt, ctx, snap, unit));
    else if (d.kind === 'move') setParams(moveRange(d.start, { x: pt.x - d.from.x, y: pt.y - d.from.y }, ctx, snap, unit));
    else {
      // 누르고 조금이라도 끌어야 그린다 (그냥 누르면 아무것도 바뀌지 않음)
      if (!d.moved && Math.hypot(pt.x - d.from.x, pt.y - d.from.y) < 4) return;
      d.moved = true;
      setParams(drawBox(pattern, d.from, pt, ctx, snap, unit));
    }
  };
  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const pt = toArena(e);
    if (!pt) return;
    const el = e.target as Element;
    const handle = el.closest('[data-handle]')?.getAttribute('data-handle') as HandleKey | null;
    if (handle) drag.current = { kind: 'handle', key: handle };
    else if (el.closest('[data-dummy]')) drag.current = { kind: 'dummy', offset: pt.x - dx };
    else if (!e.shiftKey && el.closest('[data-zone]') && movable(pattern)) drag.current = { kind: 'move', from: pt, start: pattern };
    else drag.current = { kind: 'draw', from: pt, moved: false };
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
  const shapeEl = (s: Shape, k: number, props: React.SVGProps<SVGElement>) => {
    switch (s.kind) {
      case 'rect':
        return <rect key={k} x={s.x} y={Y(s.y + s.h)} width={s.w} height={s.h} {...(props as React.SVGProps<SVGRectElement>)} />;
      case 'circle':
        return <circle key={k} cx={s.cx} cy={Y(s.cy)} r={s.r} {...(props as React.SVGProps<SVGCircleElement>)} />;
      case 'sector': {
        if (s.half >= Math.PI - 1e-6) return <circle key={k} cx={s.cx} cy={Y(s.cy)} r={s.r} {...(props as React.SVGProps<SVGCircleElement>)} />;
        const a1 = s.mid - s.half;
        const a2 = s.mid + s.half;
        const d = `M ${s.cx} ${Y(s.cy)} L ${s.cx + Math.cos(a1) * s.r} ${Y(s.cy + Math.sin(a1) * s.r)} A ${s.r} ${s.r} 0 ${2 * s.half > Math.PI ? 1 : 0} 0 ${s.cx + Math.cos(a2) * s.r} ${Y(s.cy + Math.sin(a2) * s.r)} Z`;
        return <path key={k} d={d} {...(props as React.SVGProps<SVGPathElement>)} />;
      }
      case 'line':
        return <line key={k} x1={s.x1} y1={Y(s.y1)} x2={s.x2} y2={Y(s.y2)} {...(props as React.SVGProps<SVGLineElement>)} />;
    }
  };

  const cycle = pattern.telegraphMs + pattern.activeMs + pattern.recoveryMs + pattern.cooldownMs;
  const scale = Math.max(2000, Math.ceil((cycle * 1.15) / 500) * 500);
  const counts = Object.fromEntries(KINDS.map((k) => [k, scan.spots.filter((s) => s.kind === k).length])) as Record<SpotKind, number>;
  const pct = (n: number) => `${Math.round((100 * n) / Math.max(1, scan.spots.length))}%`;
  const mark = (ok: boolean) => (ok ? <span className="text-teal-700">✓</span> : <span className="text-red-700">✗</span>);
  const cfg = boss.player;
  const isProjectile = pattern.shape === 'projectile';

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H + STRIP_GAP + STRIP_H + 2}`}
            className="block w-full cursor-crosshair touch-none rounded-md bg-stone-50 select-none"
            role="application"
            aria-label="범위 편집 화면: 빈 곳을 끌면 범위 끝이 그 자리로 와요"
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
            <line x1={0} y1={H} x2={W} y2={H} stroke="#d6d3d1" strokeWidth={2} />
            {/* 판정 범위 (바닥 아래와 아레나 밖은 자른다) */}
            <g clipPath={`url(#${clipId})`}>
              {drawing.zones.map((s, k) =>
                shapeEl(s, k, { fill: 'rgba(220, 38, 38, 0.28)', stroke: 'rgba(153, 27, 27, 0.85)', strokeWidth: 1.5, className: movable(pattern) ? 'cursor-move' : undefined, ...({ 'data-zone': '1' } as object) }),
              )}
              {drawing.paths.map((q, k) => (
                <line key={`b${k}`} x1={q.x1} y1={Y(q.y1)} x2={q.x2} y2={Y(q.y2)} stroke="rgba(220, 38, 38, 0.3)" strokeWidth={Math.max(2, 2 * q.r)} strokeLinecap="round" />
              ))}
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
            <b>빈 곳을 끌면</b> 끈 상자가 그대로 범위가 돼요(찌르기·범위. 휘두르기·돌진·탄막은 끈 곳까지 닿게). <b>범위 안을 잡고</b> 끌면 옮겨지고(범위 위에서 새로 그리려면 Shift를 누른 채), <b>흰 손잡이</b>로 변·반지름·각도를 하나씩 맞춰요(초점을 두고 방향키로 1px씩). 가는 선은 50px 눈금 — 아래 숫자는 보스 앞 거리, 왼쪽 숫자는 바닥에서 높이예요. <b>초록 플레이어</b>를 끌면 서 있는 자리가 바뀌고, 범위는 플레이어 쪽으로 나가요. 띠는 패턴이 시작할 때 그 자리에 서 있었다면 어떻게 피하는지예요.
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
          {fields ? (
            <details>
              <summary className="cursor-pointer text-xs font-medium text-stone-600">{SHAPE_LABELS[pattern.shape]} 값 그대로 보기</summary>
              <ShapeParamFields pattern={shown} onChange={(params) => onChange({ params })} className="mt-2 grid grid-cols-2 gap-2" />
            </details>
          ) : (
            <div>
              <div className="mb-1 text-xs font-medium text-stone-700">{SHAPE_LABELS[pattern.shape]} 값</div>
              <ShapeParamFields pattern={shown} onChange={(params) => onChange({ params })} className="grid grid-cols-2 gap-2" />
            </div>
          )}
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
              {scan.walkNeedMs === undefined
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
                ? ` — 탄 ${Math.floor(num(pattern, 'count', 1))}개 · 속도 ${num(pattern, 'speed', 400)}px/s`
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
