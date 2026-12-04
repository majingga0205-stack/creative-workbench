// 회피 가능성 확인 (SPEC 모듈 E '재생과 회피 가능성', 2026-12-02 추가).
// 조작 범위 안에서, 재생할 구간을 끝까지 한 번도 안 맞고 지나가는 조작을 찾는다.
// 판단 간격(기본 3프레임 = 50ms)마다 [왼쪽·가만히·오른쪽] × [점프] × [회피] 조작을 시도하고, 실제 시뮬레이션(stepSim)으로 움직인다.
// 비슷한 상태(자리·점프·구르기·쿨다운·패턴이 노린 자리)는 하나로 묶고, 판단 간격마다 많아야 beam개만 남긴다.
// 그래서 찾은 조작은 실제로 그대로 재생해도 안 맞는다(stepSim 그대로). 못 찾았다고 해서 '절대 못 피함'을 증명하지는 않는다.
// 순수 함수(제너레이터)만 있고 React·Dexie를 import하지 않는다. 화면은 next()를 나눠 불러 진행률을 보여 준다.
import { DT, initState, stepSim, type SimContext, type SimInput, type SimState } from './sim';

export type EscapeOptions = {
  /** 확인할 길이(ms) */
  durationMs: number;
  /** 판단 간격(프레임). 기본 3 (50ms) */
  stepFrames?: number;
  /** 판단 간격마다 남길 상태 수. 기본 160 */
  beam?: number;
  /** 바닥 띠 칸 크기(px). 기본 16 */
  cellPx?: number;
};

export type EscapeResult = {
  /** 끝까지 한 번도 안 맞는 조작을 찾았나 */
  ok: boolean;
  durationMs: number;
  /** 안 맞고 버틴 시간 (ok면 durationMs) */
  reachedMs: number;
  /** 프레임마다 조작 (버틴 시간까지) */
  inputs: SimInput[];
  /** 판단 간격마다, 안 맞고 있을 수 있는 칸(찾은 것). band[k][c] = 1 */
  band: Uint8Array[];
  cellPx: number;
  stepMs: number;
  /** 어떻게 해도 맞은 첫 순간과 그때 진행 중이던 패턴 */
  stuck?: { t: number; patternIds: string[] };
  /** 살펴본 상태 수 */
  explored: number;
};

type Node = { parent: number; input: SimInput };

const NONE: SimInput = { left: false, right: false, jump: false, dodge: false };

/** 이 상태에서 해 볼 조작들 (점프·회피는 그 판단 간격 첫 프레임에만 누름) */
function candidates(s: SimState, ctx: SimContext): SimInput[] {
  const c = ctx.control;
  const p = s.player;
  const canJump = c.jump && p.jumpStart === null;
  const canDodge = c.dodge && p.dodgeStart === null && s.t >= p.dodgeReadyAt;
  // 걷기를 꺼도 구르는 방향은 고를 수 있다
  const dirs: [boolean, boolean][] = c.walk || canDodge ? [[false, false], [true, false], [false, true]] : [[false, false]];
  const out: SimInput[] = [];
  for (const [left, right] of dirs) {
    const moving = left || right;
    if (c.walk || !moving) out.push({ left, right, jump: false, dodge: false });
    if (canJump && (c.walk || !moving)) out.push({ left, right, jump: true, dodge: false });
    if (canDodge) out.push({ left, right, jump: false, dodge: true });
  }
  return out;
}

/** 묶을 때 쓰는 열쇠: 자리(4px), 점프·구르기 진행(프레임), 쿨다운(판단 간격), 보는 쪽, 진행 중인 패턴이 노린 자리(16px) */
function keyOf(s: SimState, stepMs: number): string {
  const p = s.player;
  const jf = p.jumpStart === null ? -1 : Math.round((s.t - p.jumpStart) / DT);
  const df = p.dodgeStart === null ? 0 : (Math.round((s.t - p.dodgeStart) / DT) + 1) * p.dodgeDir;
  const cd = Math.max(0, Math.ceil((p.dodgeReadyAt - s.t) / stepMs));
  const tg = s.snapshots.map((sn) => `${sn.slot}:${Math.round(sn.targetX / 16)}`).join(',');
  return `${Math.round(p.x / 4)}|${jf}|${df}|${cd}|${p.facing}|${tg}`;
}

/** 많으면 자리 순으로 늘어놓고 고르게 beam개 고른다 (여러 자리를 남기려고) */
function thin<T extends { state: SimState }>(items: T[], beam: number): T[] {
  if (items.length <= beam) return items;
  const sorted = [...items].sort((a, b) => a.state.player.x - b.state.player.x || a.state.player.y - b.state.player.y);
  const out: T[] = [];
  for (let i = 0; i < beam; i++) out.push(sorted[Math.floor((i * sorted.length) / beam)]);
  return out;
}

/**
 * 회피 조작 찾기. yield로 지금까지 확인한 시간(ms)을 알려 주고, 끝나면 결과를 돌려준다.
 * 화면에서는 for…of 대신 next()를 조금씩 불러 진행률을 보여 준다. 한 번에 끝까지 돌리려면 runEscape.
 */
export function* escapeSearch(ctx: SimContext, opts: EscapeOptions): Generator<number, EscapeResult, void> {
  const stepFrames = Math.max(1, opts.stepFrames ?? 3);
  const beam = Math.max(1, opts.beam ?? 160);
  const cellPx = Math.max(4, opts.cellPx ?? 16);
  const stepMs = stepFrames * DT;
  const steps = Math.ceil(opts.durationMs / stepMs);
  const cells = Math.ceil(ctx.arena.width / cellPx);

  const nodes: Node[] = [{ parent: -1, input: NONE }];
  let frontier: { state: SimState; id: number }[] = [{ state: initState(ctx), id: 0 }];
  const band: Uint8Array[] = [];
  let explored = 0;
  let reachedSteps = 0;
  let stuckAt: number | undefined;

  for (let k = 0; k < steps; k++) {
    const next = new Map<string, { state: SimState; id: number }>();
    for (const f of frontier) {
      for (const input of candidates(f.state, ctx)) {
        let s = f.state;
        const held: SimInput = { left: input.left, right: input.right, jump: false, dodge: false };
        let hit = false;
        for (let i = 0; i < stepFrames; i++) {
          s = stepSim(s, i === 0 ? input : held, ctx);
          if (s.player.hits > 0) {
            hit = true;
            break;
          }
        }
        explored++;
        if (hit) continue;
        const key = keyOf(s, stepMs);
        if (next.has(key)) continue;
        nodes.push({ parent: f.id, input });
        next.set(key, { state: s, id: nodes.length - 1 });
      }
    }
    if (!next.size) {
      stuckAt = k;
      break;
    }
    frontier = thin([...next.values()], beam);
    const row = new Uint8Array(cells);
    for (const f of frontier) row[Math.min(cells - 1, Math.max(0, Math.floor(f.state.player.x / cellPx)))] = 1;
    band.push(row);
    reachedSteps = k + 1;
    if (k % 10 === 9) yield Math.min(opts.durationMs, reachedSteps * stepMs);
  }

  // 남은 상태 하나의 조작을 거꾸로 따라가 프레임마다 펼친다
  const ids: number[] = [];
  for (let id = frontier[0].id; id > 0; id = nodes[id].parent) ids.push(id);
  ids.reverse();
  const inputs: SimInput[] = [];
  for (const id of ids) {
    const input = nodes[id].input;
    inputs.push(input);
    for (let i = 1; i < stepFrames; i++) inputs.push({ left: input.left, right: input.right, jump: false, dodge: false });
  }

  const reachedMs = Math.min(opts.durationMs, reachedSteps * stepMs);
  const result: EscapeResult = { ok: stuckAt === undefined, durationMs: opts.durationMs, reachedMs, inputs, band, cellPx, stepMs, explored };
  if (stuckAt !== undefined) {
    const t = stuckAt * stepMs;
    const lastState = frontier[0].state;
    const live = new Set(lastState.snapshots.map((sn) => sn.patternId));
    for (const sl of ctx.slots) if (sl.start <= t + stepMs && sl.end > t) live.add(sl.patternId);
    result.stuck = { t, patternIds: [...live] };
  }
  return result;
}

/** 한 번에 끝까지 */
export function runEscape(ctx: SimContext, opts: EscapeOptions): EscapeResult {
  const g = escapeSearch(ctx, opts);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** 찾은 조작을 실제 시뮬레이션으로 다시 돌려 맞은 횟수를 센다 (찾은 조작이 맞는지 확인용) */
export function replayHits(ctx: SimContext, inputs: SimInput[]): number {
  let s = initState(ctx);
  for (const input of inputs) s = stepSim(s, input, ctx);
  return s.player.hits;
}
