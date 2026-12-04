// 2D 패턴 미리보기 (횡스크롤). 계산은 src/core/boss의 stepSim, Canvas는 그리기만 한다.
// 2026-12-02: 보스 전체 재생, 타임라인(끌어서 되감기), 플레이어 조작 범위, 회피 가능성 확인(자동 회피)
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BOSS_H,
  BOSS_W,
  DT,
  NO_INPUT,
  SHAPE_LABELS,
  dodgeCheck,
  escapeSearch,
  initState,
  makeContext,
  replayHits,
  resolveControl,
  sceneOf,
  stepSim,
  withMark,
  type EscapeResult,
  type Scene,
  type Shape,
  type SimContext,
  type SimInput,
  type SimMode,
  type SimState,
} from '../../core/boss';
import type { Boss, Pattern, PatternWarningKind, Phase, PlayerControl, WarningMark } from '../../db/types';
import { Badge, Button, Card, Select } from '../../shared/ui';
import { NumberField, WarningList } from './parts';

/** 경고 처리(의도함·무시)를 바꾼다. mark가 없으면 처리 취소 */
type OnMark = (patternId: string, kind: PatternWarningKind, mark: WarningMark | undefined) => void;

const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
const SCOPE_BOSS = '__boss';
const SCOPE_PHASE = 'phase';
const PHASE_SECONDS = [5, 10, 15, 20, 30];

type Status = { pattern?: string; shape?: string; part?: string; phase?: string; hits: number; damage: number; hp: number; invulnerable: boolean; seconds: number };
type Driver = 'manual' | 'auto';
type Escape = { key: string; result: EscapeResult; replay: number };

export function PreviewCard({ boss, phase, onMark, onControl }: { boss: Pick<Boss, 'arena' | 'player' | 'phases' | 'control'>; phase: Phase; onMark?: OnMark; onControl?: (c: PlayerControl) => void }) {
  const [scope, setScope] = useState<string>(SCOPE_PHASE); // 'phase' · '__boss' · 패턴 id
  const [phaseSec, setPhaseSec] = useState(15);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [driver, setDriver] = useState<Driver>('manual');
  const [status, setStatus] = useState<Status>({ hits: 0, damage: 0, hp: boss.player.maxHp, invulnerable: false, seconds: 0 });
  const [played, setPlayed] = useState<string[]>([]);
  const [escape, setEscape] = useState<Escape | null>(null);
  const [searching, setSearching] = useState<number | null>(null);
  const [showBand, setShowBand] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<SimState | null>(null);
  const frameRef = useRef(0);
  const held = useRef({ left: false, right: false });
  const pressed = useRef({ jump: false, dodge: false });
  const cancelSearch = useRef<() => void>(() => {});

  const control = resolveControl(boss);
  const scopeIsPattern = scope !== SCOPE_PHASE && scope !== SCOPE_BOSS && phase.patterns.some((p) => p.id === scope);
  const effScope = scopeIsPattern || scope === SCOPE_BOSS ? scope : SCOPE_PHASE;
  const cycleMs = (p?: Pattern) => (p ? p.telegraphMs + p.activeMs + p.recoveryMs + p.cooldownMs : 0);
  const sortedPhases = useMemo(() => [...boss.phases].sort((a, b) => a.order - b.order), [boss.phases]);
  const durationMs =
    effScope === SCOPE_BOSS ? Math.max(1, sortedPhases.length) * phaseSec * 1000 : effScope === SCOPE_PHASE ? 30_000 : Math.max(3000, 3 * cycleMs(phase.patterns.find((p) => p.id === effScope)));

  // 계산에 쓰는 값이 바뀔 때만 다시 만든다
  const key = JSON.stringify([boss.arena, boss.player, control, effScope, phaseSec, effScope === SCOPE_BOSS ? sortedPhases.map((ph) => [ph.id, ph.name, ph.patterns, ph.sequence]) : [phase.id, phase.patterns, phase.sequence]]);
  const ctx = useMemo<SimContext>(() => {
    const mode: SimMode =
      effScope === SCOPE_BOSS ? { kind: 'boss', phases: sortedPhases, phaseMs: phaseSec * 1000 } : effScope === SCOPE_PHASE ? { kind: 'phase', phase } : { kind: 'pattern', patternId: effScope };
    return makeContext({ arena: boss.arena, player: boss.player, control }, phase.patterns, mode, durationMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const esc = escape && escape.key === key ? escape : null;
  const nameOf = (id: string) => ctx.patterns.get(id)?.name ?? '?';

  /** 프레임 번호의 조작: 자동 회피면 찾은 조작, 직접 조작이면 키보드 */
  const inputAt = (frame: number, live: boolean): SimInput => {
    if (driver === 'auto' && esc) return esc.result.inputs[frame] ?? NO_INPUT;
    if (!live) return NO_INPUT;
    const input: SimInput = { left: held.current.left, right: held.current.right, jump: pressed.current.jump, dodge: pressed.current.dodge };
    pressed.current = { jump: false, dodge: false };
    return input;
  };

  const draw = () => {
    const s = stateRef.current;
    const c = canvas.current;
    if (!s || !c) return;
    const scene = sceneOf(s, ctx);
    const row = esc && showBand ? esc.result.band[Math.min(esc.result.band.length - 1, Math.floor(s.t / esc.result.stepMs))] : undefined;
    drawScene(c, scene, ctx, row && s.t < esc!.result.reachedMs ? { band: row, cellPx: esc!.result.cellPx } : undefined);
    setStatus({
      pattern: scene.current?.pattern.name,
      shape: scene.current ? SHAPE_LABELS[scene.current.pattern.shape] : undefined,
      part: scene.current?.part,
      phase: ctx.phases?.find((x) => s.t >= x.start && s.t < x.end)?.name,
      hits: s.player.hits,
      damage: s.player.damage,
      hp: s.player.hp,
      invulnerable: scene.invulnerable,
      seconds: s.t / 1000,
    });
    if (scene.current) {
      const shape = SHAPE_LABELS[scene.current.pattern.shape];
      setPlayed((xs) => (xs.includes(shape) ? xs : [...xs, shape]));
    }
  };

  /** t(ms)로 되감기·건너뛰기: 처음부터 그 프레임까지 다시 돌린다 (직접 조작은 그동안 가만히) */
  const seek = (ms: number) => {
    const target = Math.max(0, Math.min(Math.round(durationMs / DT), Math.round(ms / DT)));
    let s = initState(ctx);
    for (let f = 0; f < target; f++) s = stepSim(s, inputAt(f, false), ctx);
    stateRef.current = s;
    frameRef.current = target;
    draw();
  };

  const reset = () => {
    setPlayed([]);
    seek(0);
  };

  useEffect(reset, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // 조작 방식·찾은 결과가 바뀌면 지금 시각까지 그 조작으로 다시 돌린다
    seek(stateRef.current?.t ?? 0);
  }, [driver, esc?.result, showBand]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = () => {
    const s = stateRef.current;
    if (!s) return;
    stateRef.current = stepSim(s, inputAt(frameRef.current, true), ctx);
    frameRef.current++;
  };

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const loop = (now: number) => {
      acc += Math.min(100, now - last) * speed;
      last = now;
      let n = 0;
      while (acc >= DT && n < 12) {
        if ((stateRef.current?.t ?? 0) >= durationMs) {
          setPlaying(false);
          break;
        }
        step();
        acc -= DT;
        n++;
      }
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed, ctx, driver, esc]);

  // 계산 중이던 회피 확인은 범위가 바뀌거나 화면을 떠나면 멈춘다
  useEffect(() => () => cancelSearch.current(), [key]);

  const runCheck = () => {
    cancelSearch.current();
    setPlaying(false);
    const g = escapeSearch(ctx, { durationMs });
    let stopped = false;
    let timer = 0;
    cancelSearch.current = () => {
      stopped = true;
      window.clearTimeout(timer);
      setSearching(null);
    };
    setSearching(0);
    const tick = () => {
      if (stopped) return;
      const t0 = performance.now();
      let r = g.next();
      while (!r.done && performance.now() - t0 < 40) r = g.next();
      if (r.done) {
        setEscape({ key, result: r.value, replay: replayHits(ctx, r.value.inputs) });
        setSearching(null);
        setDriver('auto');
        return;
      }
      setSearching(r.value / durationMs);
      timer = window.setTimeout(tick, 0);
    };
    timer = window.setTimeout(tick, 0);
  };

  const onKey = (down: boolean) => (e: React.KeyboardEvent) => {
    const k = e.code;
    if (k === 'KeyA' || k === 'ArrowLeft') held.current.left = down;
    else if (k === 'KeyD' || k === 'ArrowRight') held.current.right = down;
    else if ((k === 'KeyW' || k === 'ArrowUp') && down && !e.repeat) pressed.current.jump = true;
    else if (k === 'Space' && down && !e.repeat) pressed.current.dodge = true;
    else return;
    e.preventDefault();
  };

  const setCtl = (patch: Partial<PlayerControl>) => onControl?.({ ...control, ...patch });

  if (!phase.patterns.length && effScope !== SCOPE_BOSS) return null;

  const r = esc?.result;
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)}초`;
  const stuckNames = r?.stuck ? [...new Set(r.stuck.patternIds.map(nameOf))].join(', ') : '';

  return (
    <Card
      title={effScope === SCOPE_BOSS ? '2D 미리보기 — 보스 전체 (횡스크롤)' : `2D 미리보기 — ${phase.name} (횡스크롤)`}
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <Select aria-label="재생할 것" className="!w-52 !py-1" value={effScope} onChange={(e) => { setScope(e.target.value); setPlaying(false); }}>
            <option value={SCOPE_PHASE}>이 페이즈 시퀀스 (30초)</option>
            <option value={SCOPE_BOSS}>보스 전체 (페이즈 차례로)</option>
            {phase.patterns.map((p) => <option key={p.id} value={p.id}>패턴 하나 반복: {p.name}</option>)}
          </Select>
          {effScope === SCOPE_BOSS && (
            <Select aria-label="페이즈마다 재생 길이" className="!w-32 !py-1" value={phaseSec} onChange={(e) => setPhaseSec(Number(e.target.value))}>
              {PHASE_SECONDS.map((x) => <option key={x} value={x}>페이즈 {x}초</option>)}
            </Select>
          )}
          <Button size="sm" variant="primary" onClick={() => { if ((stateRef.current?.t ?? 0) >= durationMs) seek(0); setPlaying(!playing); }}>{playing ? '일시정지' : '재생'}</Button>
          <Button size="sm" disabled={playing} onClick={() => { step(); draw(); }}>한 프레임</Button>
          <Button size="sm" onClick={reset}>처음부터</Button>
          <Select aria-label="재생 속도" className="!w-20 !py-1" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map((x) => <option key={x} value={x}>{x}×</option>)}
          </Select>
        </span>
      }
    >
      <div
        tabIndex={0}
        role="application"
        aria-label="미리보기 조작: A·D 이동, W 점프, Space 회피"
        onKeyDown={onKey(true)}
        onKeyUp={onKey(false)}
        onBlur={() => (held.current = { left: false, right: false })}
        className="rounded-md outline-none focus:ring-2 focus:ring-teal-600"
        data-testid="preview-stage"
      >
        <canvas ref={canvas} className="block w-full rounded-md bg-stone-50" style={{ aspectRatio: `${boss.arena.width} / ${boss.arena.height}` }} />
      </div>
      <PlaybackTimeline ctx={ctx} durationMs={durationMs} t={status.seconds * 1000} stuckMs={r && !r.ok ? r.reachedMs : undefined} onSeek={(ms) => { setPlaying(false); seek(ms); }} />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="preview-status">
        {status.phase && <span>페이즈: <b>{status.phase}</b></span>}
        <span>지금: <b>{status.pattern ?? '—'}</b>{status.shape ? ` (${status.shape})` : ''} · {status.part ?? '—'}</span>
        <span>피격 <b data-testid="hit-count">{status.hits}</b>회 · 받은 피해 {status.damage} · 체력 {status.hp}/{boss.player.maxHp}</span>
        {status.invulnerable && <Badge tone="teal">무적</Badge>}
        <span className="text-xs text-stone-500">{status.seconds.toFixed(1)}초 / {sec(durationMs)}</span>
      </div>
      <p className="mt-1 text-xs text-stone-500">
        {driver === 'manual' ? (
          <>화면을 누르고 <b>A·D(←·→)</b> 이동, <b>W(↑)</b> 점프, <b>Space</b> 회피(구르기, 무적). </>
        ) : (
          <>자동 회피: 찾은 조작대로 플레이어가 움직여요. </>
        )}
        전조는 점선 윤곽, 공격은 칠한 범위예요. 아래 막대를 누르거나 끌면 그 시각으로 가요. 재생한 모양: <span data-testid="played-shapes">{played.join(', ') || '—'}</span>
      </p>

      <div className="mt-4 rounded-md border border-stone-200 p-3" data-testid="escape-panel">
        <div className="flex flex-wrap items-center gap-2">
          <b className="text-sm text-stone-800">회피 가능성 확인</b>
          <span className="text-xs text-stone-500">— 아래 조작 범위 안에서, 재생할 것 전체({sec(durationMs)})를 한 번도 안 맞고 지나가는 조작을 찾아요</span>
          <span className="flex-1" />
          <Button size="sm" variant="primary" onClick={runCheck} disabled={searching !== null}>
            {searching !== null ? `찾는 중… ${Math.round(searching * 100)}%` : '회피 가능성 확인'}
          </Button>
          {searching !== null && <Button size="sm" variant="ghost" onClick={() => cancelSearch.current()}>멈추기</Button>}
        </div>
        {r ? (
          <div className="mt-2 text-sm" data-testid="escape-result">
            {r.ok ? (
              <p className="text-teal-800">✓ {sec(r.durationMs)} 동안 한 번도 안 맞고 피하는 조작을 찾았어요. 찾은 조작을 그대로 다시 돌려도 {esc!.replay}번 맞아요.</p>
            ) : (
              <p className="text-red-800">
                ✗ {sec(r.reachedMs)}쯤{stuckNames ? ` ‘${stuckNames}’` : ''} 때 어떻게 움직여도 맞아요(찾아본 조작 안에서). 그 전까지 버틴 조작은 자동 회피로 볼 수 있어요. 조작 범위를 넓히거나 그 패턴의 전조·범위를 고쳐 보세요.
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-stone-600">플레이어:</span>
              {(
                [
                  ['manual', '직접 조작'],
                  ['auto', '자동 회피 (찾은 조작)'],
                ] as [Driver, string][]
              ).map(([d, label]) => (
                <Button key={d} size="sm" variant={driver === d ? 'primary' : 'secondary'} aria-pressed={driver === d} onClick={() => setDriver(d)}>
                  {label}
                </Button>
              ))}
              <label className="ml-2 flex items-center gap-1 text-stone-600">
                <input type="checkbox" checked={showBand} onChange={(e) => setShowBand(e.target.checked)} /> 바닥에 피할 수 있는 자리 보기
              </label>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-xs text-stone-500">판단은 0.05초마다 걷기·점프·회피를 골라 보며, 찾은 조작은 미리보기에서 그대로 재생해 확인해요. 못 찾았다고 해서 절대 못 피한다는 뜻은 아니에요.</p>
        )}
        <details className="mt-3" open={!!boss.control}>
          <summary className="cursor-pointer text-xs font-medium text-stone-700">플레이어 조작 범위 — 어디까지 어떤 조작으로 움직일 수 있나</summary>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" data-testid="control-fields">
            <NumberField label="왼쪽 끝" unit="px" max={boss.arena.width} value={control.minX} onChange={(n) => setCtl({ minX: n })} />
            <NumberField label="오른쪽 끝" unit="px" max={boss.arena.width} value={control.maxX} onChange={(n) => setCtl({ maxX: n })} />
            <NumberField label="시작 자리" unit="px" max={boss.arena.width} value={control.startX} onChange={(n) => setCtl({ startX: n })} />
            <label className="flex items-end gap-1.5 pb-1.5 text-xs text-stone-700">
              <input type="checkbox" checked={control.bossBlocks} onChange={(e) => setCtl({ bossBlocks: e.target.checked })} /> 보스 몸을 못 지나감
            </label>
            <fieldset className="col-span-2 flex items-end gap-3 pb-1.5 text-xs text-stone-700">
              <legend className="sr-only">쓸 수 있는 조작</legend>
              <span className="text-stone-500">쓸 수 있는 조작:</span>
              {(
                [
                  ['walk', '걷기'],
                  ['jump', '점프'],
                  ['dodge', '회피'],
                ] as ['walk' | 'jump' | 'dodge', string][]
              ).map(([k, label]) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="checkbox" checked={control[k]} onChange={(e) => setCtl({ [k]: e.target.checked })} /> {label}
                </label>
              ))}
            </fieldset>
          </div>
          <p className="mt-1 text-[11px] text-stone-500">몸 가운데가 아니라 몸 전체가 왼쪽 끝~오른쪽 끝 안에 있어요. 이 설정은 미리보기 직접 조작, 피할 수 있나 표, 범위 편집의 바닥 띠·필요한 전조에도 똑같이 쓰여요. 화면의 회색은 갈 수 없는 곳이에요.</p>
        </details>
      </div>
      <DodgeTable boss={boss} patterns={phase.patterns} onMark={onMark} />
    </Card>
  );
}

/** 재생 막대: 패턴마다 전조·공격, 보스 전체면 페이즈 구간, 지금 시각. 누르거나 끌면 그 시각으로 간다 */
function PlaybackTimeline({ ctx, durationMs, t, stuckMs, onSeek }: { ctx: SimContext; durationMs: number; t: number; stuckMs?: number; onSeek: (ms: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const pct = (ms: number) => `${(Math.max(0, Math.min(ms, durationMs)) / durationMs) * 100}%`;
  const at = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    onSeek(((e.clientX - r.left) / r.width) * durationMs);
  };
  const slots = ctx.slots.filter((s) => s.start < durationMs);
  const ticks = durationMs > 30_000 ? 10_000 : durationMs > 10_000 ? 5_000 : 1_000;
  return (
    <div className="mt-2 select-none">
      <div
        ref={box}
        className="relative h-9 w-full cursor-pointer overflow-hidden rounded bg-stone-100"
        role="slider"
        aria-label="재생 시각"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationMs)}
        aria-valuenow={Math.round(t)}
        tabIndex={0}
        data-testid="playback-timeline"
        onKeyDown={(e) => {
          const d = e.key === 'ArrowRight' ? 100 : e.key === 'ArrowLeft' ? -100 : 0;
          if (!d) return;
          e.preventDefault();
          onSeek(t + d);
        }}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          at(e);
        }}
        onPointerMove={(e) => dragging.current && at(e)}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        {ctx.phases?.map((ph, k) => (
          <div key={ph.id} className={`absolute inset-y-0 ${k % 2 ? 'bg-stone-200/70' : ''}`} style={{ left: pct(ph.start), width: `calc(${pct(ph.end)} - ${pct(ph.start)})` }}>
            <span className="pointer-events-none absolute top-0 left-1 text-[10px] text-stone-600">{ph.name}</span>
          </div>
        ))}
        {slots.map((s) => {
          const p = ctx.patterns.get(s.patternId);
          if (!p) return null;
          return (
            <div key={s.index} className="absolute bottom-1 flex h-3" style={{ left: pct(s.start), width: `calc(${pct(s.start + p.telegraphMs + p.activeMs)} - ${pct(s.start)})` }} title={`${p.name} · ${(s.start / 1000).toFixed(1)}초`}>
              <div className="h-full bg-amber-300" style={{ width: `${(p.telegraphMs / Math.max(1, p.telegraphMs + p.activeMs)) * 100}%` }} />
              <div className="h-full flex-1 bg-red-500" />
            </div>
          );
        })}
        {stuckMs !== undefined && <div className="absolute inset-y-0 w-0.5 bg-red-700" style={{ left: pct(stuckMs) }} title="여기서 어떻게 움직여도 맞아요" />}
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-teal-700" style={{ left: pct(t) }} />
      </div>
      <div className="mt-0.5 flex justify-between text-[10px] text-stone-500">
        {Array.from({ length: Math.floor(durationMs / ticks) + 1 }, (_, k) => k * ticks).map((ms) => <span key={ms}>{ms / 1000}초</span>)}
      </div>
    </div>
  );
}

// ───────────── 그리기 ─────────────

/** overlay.band: 회피 가능성 확인에서 찾은, 지금 안 맞고 있을 수 있는 칸 */
function drawScene(c: HTMLCanvasElement, scene: Scene, ctx: SimContext, overlay?: { band: Uint8Array; cellPx: number }) {
  const W = ctx.arena.width;
  const H = ctx.arena.height;
  const ratio = window.devicePixelRatio || 1;
  const cssW = c.clientWidth || W;
  const scale = cssW / W;
  if (c.width !== Math.round(cssW * ratio)) {
    c.width = Math.round(cssW * ratio);
    c.height = Math.round(H * scale * ratio);
  }
  const g = c.getContext('2d');
  if (!g) return;
  g.setTransform(ratio * scale, 0, 0, ratio * scale, 0, 0);
  g.clearRect(0, 0, W, H);
  // 바닥
  g.fillStyle = '#e7e5e4';
  g.fillRect(0, H - 2, W, 2);
  const Y = (y: number) => H - y;
  // 플레이어가 갈 수 없는 곳 (조작 범위 밖)
  g.fillStyle = 'rgba(120, 113, 108, 0.14)';
  if (ctx.control.minX > 0) g.fillRect(0, 0, ctx.control.minX, H);
  if (ctx.control.maxX < W) g.fillRect(ctx.control.maxX, 0, W - ctx.control.maxX, H);
  // 찾은 피할 수 있는 자리 (바닥에 초록 띠)
  if (overlay) {
    g.fillStyle = 'rgba(13, 148, 136, 0.45)';
    overlay.band.forEach((v, i) => v && g.fillRect(i * overlay.cellPx, H - 8, overlay.cellPx, 6));
  }

  // 안쪽 빈 반지름(도넛)은 안쪽 원을 거꾸로 그려 evenodd로 비운다
  const path = (s: Shape) => {
    g.beginPath();
    if (s.kind === 'rect') g.rect(s.x, Y(s.y + s.h), s.w, s.h);
    else if (s.kind === 'circle') {
      g.arc(s.cx, Y(s.cy), s.r, 0, Math.PI * 2);
      if (s.inner) {
        g.moveTo(s.cx + s.inner, Y(s.cy));
        g.arc(s.cx, Y(s.cy), s.inner, 0, Math.PI * 2, true);
      }
    } else if (s.kind === 'sector') {
      if (s.inner) {
        g.arc(s.cx, Y(s.cy), s.r, -(s.mid + s.half), -(s.mid - s.half));
        g.arc(s.cx, Y(s.cy), s.inner, -(s.mid - s.half), -(s.mid + s.half), true);
      } else {
        g.moveTo(s.cx, Y(s.cy));
        g.arc(s.cx, Y(s.cy), s.r, -(s.mid + s.half), -(s.mid - s.half));
      }
      g.closePath();
    } else {
      g.moveTo(s.x1, Y(s.y1));
      g.lineTo(s.x2, Y(s.y2));
    }
  };

  // 위험 범위: 전조 = 점선 윤곽, 공격 = 칠함. 빈 칸은 잘라 낸다
  for (const h of scene.hazards) {
    g.save();
    if (h.cuts?.length) {
      g.beginPath();
      g.rect(-W, -H, 3 * W, 3 * H);
      for (const c of h.cuts) g.rect(c.x, Y(c.y + c.h), c.w, c.h);
      g.clip('evenodd');
    }
    path(h.shape);
    if (h.phase === 'telegraph') {
      g.setLineDash([6, 4]);
      g.strokeStyle = 'rgba(217, 119, 6, 0.9)';
      g.lineWidth = 2;
      g.stroke();
      if (h.shape.kind !== 'line') {
        g.fillStyle = 'rgba(251, 191, 36, 0.15)';
        g.fill('evenodd');
      }
      g.setLineDash([]);
    } else {
      g.fillStyle = 'rgba(220, 38, 38, 0.55)';
      g.fill('evenodd');
      g.strokeStyle = 'rgba(153, 27, 27, 0.9)';
      g.lineWidth = 1;
      g.stroke();
    }
    g.restore();
  }

  // 보스
  g.fillStyle = '#44403c';
  g.fillRect(scene.bossX - BOSS_W / 2, Y(BOSS_H), BOSS_W, BOSS_H);
  g.fillStyle = '#fafaf9';
  g.font = '12px Pretendard Variable, Pretendard, sans-serif';
  g.textAlign = 'center';
  g.fillText('보스', scene.bossX, Y(BOSS_H) + 16);

  // 플레이어
  const p = scene.player;
  g.fillStyle = scene.invulnerable ? 'rgba(13, 148, 136, 0.35)' : '#0d9488';
  g.fillRect(p.x, Y(p.y + p.h), p.w, p.h);
  if (scene.invulnerable) {
    g.strokeStyle = '#0f766e';
    g.lineWidth = 2;
    g.strokeRect(p.x, Y(p.y + p.h), p.w, p.h);
  }

  // 지금 패턴
  if (scene.current) {
    g.textAlign = 'left';
    g.fillStyle = '#292524';
    g.font = '14px Pretendard Variable, Pretendard, sans-serif';
    g.fillText(`${scene.current.pattern.name} · ${scene.current.part}`, 12, 22);
  }
}

/** 기획서 스냅샷용: 상태 하나를 그린 PNG 주소 */
export function renderSnapshot(state: SimState, ctx: SimContext, width = 480): string {
  const c = document.createElement('canvas');
  c.style.width = `${width}px`;
  Object.defineProperty(c, 'clientWidth', { value: width });
  drawScene(c, sceneOf(state, ctx), ctx);
  return c.toDataURL('image/png');
}

// ───────────── 피할 수 있나 ─────────────

function DodgeTable({ boss, patterns, onMark }: { boss: Pick<Boss, 'arena' | 'player' | 'control'>; patterns: Pattern[]; onMark?: OnMark }) {
  // 경고 처리만 바뀌었을 때는 다시 계산하지 않는다
  const key = JSON.stringify([boss.arena, boss.player, boss.control, patterns.map((p) => [p.id, p.shape, p.telegraphMs, p.activeMs, p.recoveryMs, p.cooldownMs, p.params])]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const checks = useMemo(() => new Map(patterns.map((p) => [p.id, dodgeCheck(p, boss)])), [key]);
  const rows = patterns.flatMap((p) => (checks.has(p.id) ? [{ p, r: checks.get(p.id)! }] : []));
  const mark = (ok: boolean) => (ok ? <span className="text-teal-700">✓</span> : <span className="text-red-700">✗</span>);
  return (
    <div className="mt-4">
      <div className="mb-1 text-sm font-medium text-stone-700">피할 수 있나 — 패턴 시작(전조 시작) 순간 그 거리에 서 있을 때</div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm" data-testid="dodge-table">
          <thead>
            <tr className="border-b border-stone-200 text-left text-xs text-stone-500">
              <th className="py-1.5 font-medium">패턴 (의도한 대응)</th>
              {rows[0]?.r.map((x) => <th key={x.distance} className="py-1.5 font-medium">{x.distance} ({x.gapPx}px)</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ p, r }) => {
              const reach = r.filter((x) => x.hitWhenStill);
              const want = p.counter === '점프' ? 'jump' : p.counter === '회피' ? 'dodge' : null;
              const intendedFails = want && reach.length > 0 && !reach.some((x) => x[want]);
              return (
                <tr key={p.id} className="border-b border-stone-100 align-top">
                  <td className="py-1.5 pr-2">
                    <b>{p.name}</b> <span className="text-xs text-stone-500">({SHAPE_LABELS[p.shape]} · {p.counter})</span>
                    {intendedFails && (
                      <WarningList
                        className="mt-1"
                        warnings={[withMark(p, { patternId: p.id, kind: 'counter', message: `의도한 대응(${p.counter})으로는 어느 거리에서도 못 피해요` })]}
                        onMark={(kind, mark) => onMark?.(p.id, kind, mark)}
                      />
                    )}
                  </td>
                  {r.map((x) => (
                    <td key={x.distance} className="py-1.5 text-xs">
                      {!x.hitWhenStill ? (
                        <span className="text-stone-400">닿지 않음</span>
                      ) : (
                        <span className="flex flex-wrap gap-x-2">
                          <span>걸어서 {mark(x.walk)}</span>
                          <span>회피 {mark(x.dodge)}</span>
                          <span>점프 {mark(x.jump)}</span>
                          {!x.walk && !x.dodge && !x.jump && <b className="text-red-700">못 피함</b>}
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-stone-500">걸어서 = 전조 시작부터 한쪽으로 계속 걸음 · 회피 = 한 번 굴러 무적 시간으로 넘김 · 점프 = 한 번 뛰어 범위 위로 넘김. {resolveControl(boss).bossBlocks ? '보스 몸을 못 지나가요(조작 범위 설정).' : '보스와 몸은 부딪히지 않아요(보스 뒤로 굴러 빠져나갈 수 있음).'} 플레이어 조작 범위(움직일 수 있는 곳·쓸 수 있는 조작)를 따라요.</p>
    </div>
  );
}
