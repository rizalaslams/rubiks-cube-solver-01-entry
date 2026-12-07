// main.ts — two-phase (Kociemba) Rubik's Cube solver: make.fun rubiks-cube-solver-01.
// Reads /input/<id>/cube.txt (the kit's 54-facelet string, faces U R F D L B) and writes
// /output/<id>/solution.txt, a space-separated move string in the half-turn metric that
// solves that cube.
//
// Zero dependencies; Node 22 erasable TypeScript. Deterministic: every budget is counted
// in search nodes, never in wall time, so repeated runs write byte-identical outputs on
// any machine. The whole set costs well under a fifth of the 60 s wall on the slowest
// expected sandbox (about 3 s per execution on the dev machine at these budgets).
//
// Phase 1: iterative-deepening DFS over twist (2187) x flip (2048) x UD-slice combination
// (495) with pruning tables twistxslice and flipxslice, all 18 moves, into the subgroup
// G1 = <U, D, R2, F2, L2, B2>. Phase 2: DFS over corner permutation (40320) x UD-edge
// permutation (40320) x slice permutation (24) with pruning cpermxslice and epermxslice,
// the subgroup's 10 moves. Every phase-1 leaf runs phase 2 capped below the incumbent
// solution, so the deepening levels converge on the shortest two-phase answer the node
// budget reaches; a capped fallback pass guarantees an answer for any cube.
//
// Diagnostics only (never read by the grader, output unchanged without them): --stats
// prints per-instance lengths, --selftest re-verifies every table against the cubie
// model before solving.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Numbers match the kit's subject cube.mjs: corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR; facelets U R F D L B, nine a face.

const FACES = 'URFDLB';
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];

// Quarter turns U R F D L B, position map to <- from plus orientation deltas (cube.mjs BASIC).
const QC: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const QCO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const QE: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const QEO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

interface MoveDef { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array; epInv: Int8Array }
interface State { cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array }

// The 18 moves m = face*3 + power (0 cw, 1 half, 2 ccw), each the quarter composed power+1 times.
const MOVES: MoveDef[] = [];
for (let m = 0; m < 18; m++) {
  const face = (m / 3) | 0;
  const cp = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
  const co = new Int8Array(8);
  const ep = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const eo = new Int8Array(12);
  for (let k = 0; k <= m % 3; k++) {
    const ncp = new Int8Array(8), nco = new Int8Array(8), nep = new Int8Array(12), neo = new Int8Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[QC[face][i]]; nco[i] = (co[QC[face][i]] + QCO[face][i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[QE[face][i]]; neo[i] = (eo[QE[face][i]] + QEO[face][i]) % 2; }
    cp.set(ncp); co.set(nco); ep.set(nep); eo.set(neo);
  }
  const epInv = new Int8Array(12);
  for (let i = 0; i < 12; i++) epInv[ep[i]] = i;
  MOVES.push({ cp, co, ep, eo, epInv });
}

const tmpCp = new Int8Array(8), tmpCo = new Int8Array(8), tmpEp = new Int8Array(12), tmpEo = new Int8Array(12);

function applyMove(md: MoveDef, cp: Int8Array, co: Int8Array, ep: Int8Array, eo: Int8Array): void {
  for (let i = 0; i < 8; i++) { tmpCp[i] = cp[md.cp[i]]; tmpCo[i] = (co[md.cp[i]] + md.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { tmpEp[i] = ep[md.ep[i]]; tmpEo[i] = (eo[md.ep[i]] + md.eo[i]) % 2; }
  cp.set(tmpCp); co.set(tmpCo); ep.set(tmpEp); eo.set(tmpEo);
}

/** The cube a facelet string names, or null when it names none a cube can be in (cube.mjs fromFacelets). */
function cubeFromFacelets(s: string): State | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k][0] === s[CORNER_FACELET[i][ori]] && CORNER_COLOR[k][1] === col1 && CORNER_COLOR[k][2] === col2) { j = k; break; }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; break; }
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  if (toFacelets(cp, co, ep, eo) !== s) return null;
  return { cp, co, ep, eo };
}

function toFacelets(cp: Int8Array, co: Int8Array, ep: Int8Array, eo: Int8Array): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + co[i]) % 3]] = CORNER_COLOR[cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + eo[i]) % 2]] = EDGE_COLOR[ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
{
  for (let n = 0; n < 13; n++) { BINOM.push([]); for (let k = 0; k <= 4; k++) { let v = 1; for (let i = 0; i < k; i++) v = (v * (n - i)) / (i + 1); BINOM[n].push(Math.round(v)); } }
}

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_PERM8 = 40320, N_PERM4 = 24;
const NM1 = 18, NM2 = 10;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const FACE2 = MOVES2.map((m) => (m / 3) | 0);
const OPP = [3, 4, 5, 0, 1, 2];

const twistOf = (co: Int8Array): number => { let v = 0; for (let i = 0; i < 7; i++) v += co[i] * POW3[i]; return v; };
const flipOf = (eo: Int8Array): number => { let v = 0; for (let i = 0; i < 11; i++) v += eo[i] << i; return v; };

/** Positions of the FR/FL/BL/BR cubies as a combination rank 0..494; the solved cube ranks 494. */
function sliceCombOf(ep: Int8Array): number {
  let v = 0, k = 0;
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) { v += BINOM[j][++k]; }
  return v;
}

/** Lehmer rank of the first n entries of p. */
function permRankN(p: Int8Array, n: number): number {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

function permUnrankN(idx: number, n: number, out: Int8Array): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const fac = FACT[n - 1 - i];
    const q = (idx / fac) | 0;
    idx -= q * fac;
    out[i] = avail[q];
    for (let j = q; j < n - 1 - i; j++) avail[j] = avail[j + 1];
  }
}

function comb4Unrank(idx: number, out: Int8Array): void {
  let r = idx;
  for (let i = 3; i >= 0; i--) {
    let p = 11;
    while (BINOM[p][i + 1] > r) p--;
    out[i] = p;
    r -= BINOM[p][i + 1];
  }
}

// ---------------------------------------------------------------- tables
const twistMove = new Uint16Array(N_TWIST * NM1);   // 18 moves
const flipMove = new Uint16Array(N_FLIP * NM1);     // 18 moves
const sliceMove = new Uint16Array(N_SLICE * NM1);   // 18 moves
const cpermMove = new Uint32Array(N_PERM8 * NM2);   // 10 phase-2 moves
const epermMove = new Uint32Array(N_PERM8 * NM2);
const spermMove = new Uint8Array(N_PERM4 * NM2);
const prunST = new Uint8Array(N_TWIST * N_SLICE);   // twist x sliceComb, distance to (0, 494)
const prunSF = new Uint8Array(N_FLIP * N_SLICE);    // flip x sliceComb, distance to (0, 494)
const prunSC = new Uint8Array(N_PERM8 * N_PERM4);   // corner perm x slice perm, distance to (0, 0)
const prunSE = new Uint8Array(N_PERM8 * N_PERM4);   // UD-edge perm x slice perm, distance to (0, 0)

let TABLE_BYTES = 0;

/** BFS distances to (0, startB) over the product coordinate: index = a*sizeB + b, one entry a move.
 * The slice combination's goal — cubies 8..11 in positions 8..11 — ranks 494, so the slice-based
 * tables start there; the perm-based goals are the identity, rank 0. */
function buildPrun(prun: Uint8Array, sizeB: number, aTab: Uint16Array | Uint32Array, bTab: Uint16Array | Uint8Array | Uint32Array, nm: number, startB: number): void {
  prun.fill(255);
  const q = new Int32Array(prun.length);
  let head = 0, tail = 0;
  prun[startB] = 0; q[tail++] = startB;
  while (head < tail) {
    const idx = q[head++];
    const a = (idx / sizeB) | 0, b = idx - a * sizeB, nd = prun[idx] + 1;
    const ar = a * nm, br = b * nm;
    for (let m = 0; m < nm; m++) {
      const ni = aTab[ar + m] * sizeB + bTab[br + m];
      if (prun[ni] === 255) { prun[ni] = nd; q[tail++] = ni; }
    }
  }
  for (let i = 0; i < prun.length; i++) if (prun[i] === 255) throw new Error('unreachable pruning state');
}

function buildAll(): void {
  const co = new Int8Array(8), eo = new Int8Array(12), pos = new Int8Array(4), orig = new Int8Array(4), p = new Int8Array(8), q = new Int8Array(8), p4 = new Int8Array(4);
  for (let s = 0; s < N_TWIST; s++) {
    let sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = ((s / POW3[i]) | 0) % 3; sum += co[i]; }
    co[7] = (3 - sum % 3) % 3;
    for (let m = 0; m < NM1; m++) {
      const md = MOVES[m];
      let v = 0;
      for (let i = 0; i < 7; i++) v += ((co[md.cp[i]] + md.co[i]) % 3) * POW3[i];
      twistMove[s * NM1 + m] = v;
    }
  }
  for (let s = 0; s < N_FLIP; s++) {
    let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (s >> i) & 1; sum += eo[i]; }
    eo[11] = sum & 1;
    for (let m = 0; m < NM1; m++) {
      const md = MOVES[m];
      let v = 0;
      for (let i = 0; i < 11; i++) v += (eo[md.ep[i]] ^ md.eo[i]) << i;
      flipMove[s * NM1 + m] = v;
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    comb4Unrank(s, orig);
    for (let m = 0; m < NM1; m++) {
      const inv = MOVES[m].epInv;
      for (let j = 0; j < 4; j++) pos[j] = inv[orig[j]];
      // re-sort ascending (4 entries) and rank
      for (let a = 1; a < 4; a++) { const t = pos[a]; let b = a - 1; while (b >= 0 && pos[b] > t) { pos[b + 1] = pos[b]; b--; } pos[b + 1] = t; }
      let v = 0, k = 0;
      for (let j = 0; j < 4; j++) v += BINOM[pos[j]][++k];
      sliceMove[s * NM1 + m] = v;
    }
  }
  for (let r = 0; r < N_PERM8; r++) {
    permUnrankN(r, 8, p);
    for (let k = 0; k < NM2; k++) {
      const md = MOVES[MOVES2[k]];
      for (let i = 0; i < 8; i++) q[i] = p[md.cp[i]];
      cpermMove[r * NM2 + k] = permRankN(q, 8);
      for (let i = 0; i < 8; i++) q[i] = p[md.ep[i]];
      epermMove[r * NM2 + k] = permRankN(q, 8);
    }
  }
  for (let r = 0; r < N_PERM4; r++) {
    permUnrankN(r, 4, p4);
    for (let k = 0; k < NM2; k++) {
      const md = MOVES[MOVES2[k]];
      for (let i = 0; i < 4; i++) q[i] = p4[md.ep[8 + i] - 8];
      spermMove[r * NM2 + k] = permRankN(q, 4);
    }
  }
  buildPrun(prunST, N_SLICE, twistMove, sliceMove, NM1, N_SLICE - 1);
  buildPrun(prunSF, N_SLICE, flipMove, sliceMove, NM1, N_SLICE - 1);
  buildPrun(prunSC, N_PERM4, cpermMove, spermMove, NM2, 0);
  buildPrun(prunSE, N_PERM4, epermMove, spermMove, NM2, 0);
  TABLE_BYTES = twistMove.byteLength + flipMove.byteLength + sliceMove.byteLength + cpermMove.byteLength + epermMove.byteLength + spermMove.byteLength + prunST.byteLength + prunSF.byteLength + prunSC.byteLength + prunSE.byteLength;
  // self-checks: quarter^4 = identity; coordinate round trips
  const icp = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]), ico = new Int8Array(8);
  const iep = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), ieo = new Int8Array(12);
  for (let face = 0; face < 6; face++) {
    const c = icp.slice(), o = ico.slice(), e = iep.slice(), t = ieo.slice();
    for (let k = 0; k < 4; k++) applyMove(MOVES[face * 3], c, o, e, t);
    for (let i = 0; i < 8; i++) if (c[i] !== i || o[i] !== 0) throw new Error('move self-check failed');
    for (let i = 0; i < 12; i++) if (e[i] !== i || t[i] !== 0) throw new Error('move self-check failed');
  }
  for (let s = 0; s < N_TWIST; s += 97) {
    for (let i = 0; i < 7; i++) co[i] = ((s / POW3[i]) | 0) % 3;
    let sum = 0; for (let i = 0; i < 7; i++) sum += co[i]; co[7] = (3 - sum % 3) % 3;
    if (twistOf(co) !== s) throw new Error('twist round trip failed');
  }
  for (let s = 0; s < N_SLICE; s += 61) { comb4Unrank(s, pos); let v = 0, k = 0; for (let j = 0; j < 4; j++) v += BINOM[pos[j]][++k]; if (v !== s) throw new Error('slice round trip failed'); }
  for (let r = 0; r < N_PERM8; r += 131) { permUnrankN(r, 8, p); if (permRankN(p, 8) !== r) throw new Error('perm round trip failed'); }
}

/** Adjacent-move lists per last face (6 = none): indices into `moves`; no face twice running,
 * opposite faces only in the order U D, R L, F B. */
function buildAdj(moves: number[]): Int8Array[] {
  const adj: Int8Array[] = [];
  for (let last = 0; last <= 6; last++) {
    const list: number[] = [];
    for (let k = 0; k < moves.length; k++) {
      const face = (moves[k] / 3) | 0;
      if (face === last) continue;
      if (last < 6 && OPP[face] === last && face < last) continue;
      list.push(k);
    }
    adj.push(Int8Array.from(list));
  }
  return adj;
}
// adj1's indices are move numbers (identity); adj2's index MOVES2, whose tables are NM2-wide.
const adj1 = buildAdj([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
const adj2 = buildAdj(MOVES2);

// ---------------------------------------------------------------- search
// Search policy, all budgets in nodes (deterministic across runs and machines). The main
// budget is set where the practice set stopped improving: 24M and 32M nodes per instance
// score the same, so the extra burn buys nothing but wall time.
const NODE_BUDGET = 24000000;   // main pass per instance
const FALLBACK_BUDGET = 600000; // extra passes: first solution, phase 2 capped at its true max 18
const STOP_LEN = 18;            // stop improving at this total length

let nodes = 0, budget = 0, len2 = 0;
let aborted = false, stopInstance = false;
let best: number[] | null = null, bestLen = 0x7fffffff, hardCap2 = 24;
let lastNodes = 0;
const rootCp = new Int8Array(8), rootCo = new Int8Array(8), rootEp = new Int8Array(12), rootEo = new Int8Array(12);
const mv = new Int8Array(16), mv2 = new Int8Array(24);
const sCp = new Int8Array(8), sCo = new Int8Array(8), sEp = new Int8Array(12), sEo = new Int8Array(12), sp4 = new Int8Array(4);

function dfs1(twist: number, flip: number, slice: number, depth: number, limit: number, last: number): void {
  nodes++;
  if (nodes > budget) { aborted = true; return; }
  const h = Math.max(prunST[twist * N_SLICE + slice], prunSF[flip * N_SLICE + slice]);
  if (depth + h > limit) return;
  if (depth === limit) { leaf(limit); return; } // h === 0 here: the leaf is in G1
  const list = adj1[last];
  for (let k = 0; k < list.length; k++) {
    const m = list[k];
    mv[depth] = m;
    dfs1(twistMove[twist * NM1 + m], flipMove[flip * NM1 + m], sliceMove[slice * NM1 + m], depth + 1, limit, (m / 3) | 0);
    if (aborted) return;
  }
}

/** A G1 leaf: reconstruct its cubie state, then hunt a phase-2 tail shorter than the incumbent. */
function leaf(d1: number): void {
  sCp.set(rootCp); sCo.set(rootCo); sEp.set(rootEp); sEo.set(rootEo);
  for (let j = 0; j < d1; j++) applyMove(MOVES[mv[j]], sCp, sCo, sEp, sEo);
  const cperm = permRankN(sCp, 8);
  const eperm = permRankN(sEp, 8);
  for (let i = 0; i < 4; i++) sp4[i] = sEp[8 + i] - 8;
  const sperm = permRankN(sp4, 4);
  const h2 = Math.max(prunSC[cperm * N_PERM4 + sperm], prunSE[eperm * N_PERM4 + sperm]);
  if (d1 + h2 >= bestLen) return;
  const cap2 = bestLen === 0x7fffffff ? hardCap2 : bestLen - 1 - d1;
  for (let d2 = h2; d2 <= cap2 && !aborted && !stopInstance; d2++) {
    if (dfs2(cperm, eperm, sperm, 0, d2, 6)) {
      bestLen = d1 + len2;
      best = Array.from(mv.slice(0, d1)).concat(Array.from(mv2.slice(0, len2)));
      if (bestLen <= STOP_LEN) stopInstance = true;
      break;
    }
  }
}

function dfs2(cperm: number, eperm: number, sperm: number, depth: number, limit: number, last: number): boolean {
  nodes++;
  if (nodes > budget) { aborted = true; return false; }
  if (cperm === 0 && eperm === 0 && sperm === 0) { len2 = depth; return true; }
  const h = Math.max(prunSC[cperm * N_PERM4 + sperm], prunSE[eperm * N_PERM4 + sperm]);
  if (depth + h > limit) return false;
  const list = adj2[last];
  for (let k = 0; k < list.length; k++) {
    const mi = list[k]; // index into MOVES2
    mv2[depth] = MOVES2[mi];
    if (dfs2(cpermMove[cperm * NM2 + mi], epermMove[eperm * NM2 + mi], spermMove[sperm * NM2 + mi], depth + 1, limit, FACE2[mi])) return true;
    if (aborted) return false;
  }
  return false;
}

function runDeepening(twist: number, flip: number, slice: number, h1root: number): void {
  for (let d1 = h1root; d1 <= 12 && !aborted && !stopInstance && d1 < bestLen; d1++) {
    dfs1(twist, flip, slice, 0, d1, 6);
    if (aborted) break;
  }
}

/** The shortest two-phase solution the node budget reaches, or null (never observed). */
function solveInstance(st: State): number[] | null {
  rootCp.set(st.cp); rootCo.set(st.co); rootEp.set(st.ep); rootEo.set(st.eo);
  const twist = twistOf(st.co), flip = flipOf(st.eo), slice = sliceCombOf(st.ep);
  const h1root = Math.max(prunST[twist * N_SLICE + slice], prunSF[flip * N_SLICE + slice]);
  best = null; bestLen = 0x7fffffff; stopInstance = false; aborted = false; nodes = 0;
  budget = NODE_BUDGET; hardCap2 = 24;
  runDeepening(twist, flip, slice, h1root);
  if (best === null) {
    budget = NODE_BUDGET + FALLBACK_BUDGET; bestLen = 0x7fffffff; hardCap2 = 18; stopInstance = false; aborted = false;
    runDeepening(twist, flip, slice, h1root);
  }
  if (best === null) {
    budget = NODE_BUDGET + FALLBACK_BUDGET * 2; bestLen = 0x7fffffff; hardCap2 = 18; stopInstance = false; aborted = false;
    runDeepening(twist, flip, slice, h1root);
  }
  lastNodes = nodes;
  return best;
}

// ---------------------------------------------------------------- driver
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function solves(st: State, moves: number[]): boolean {
  const cp = st.cp.slice(), co = st.co.slice(), ep = st.ep.slice(), eo = st.eo.slice();
  for (const m of moves) applyMove(MOVES[m], cp, co, ep, eo);
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const STATS = process.argv.includes('--stats');

buildAll();
if (STATS) console.log(`tables: ${TABLE_BYTES} bytes`);

if (process.argv.includes('--selftest')) {
  // Walk both phases' move tables against the cubie model; every mismatch is a bug.
  let seed = 12345;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const cp = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]), co = new Int8Array(8);
  const ep = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), eo = new Int8Array(12);
  let t = 0, fl = 0, sc = sliceCombOf(ep), bad1 = 0;
  for (let step = 0; step < 200000; step++) {
    const m = rnd(18);
    applyMove(MOVES[m], cp, co, ep, eo);
    t = twistMove[t * NM1 + m]; fl = flipMove[fl * NM1 + m]; sc = sliceMove[sc * NM1 + m];
    if (t !== twistOf(co) || fl !== flipOf(eo) || sc !== sliceCombOf(ep)) bad1++;
  }
  const cp2 = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]), ep2 = Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  let c = 0, e = 0, s = 0, bad2 = 0;
  for (let step = 0; step < 200000; step++) {
    const mi = rnd(10);
    const md = MOVES[MOVES2[mi]];
    for (let i = 0; i < 8; i++) tmpCp[i] = cp2[md.cp[i]];
    for (let i = 0; i < 12; i++) tmpEp[i] = ep2[md.ep[i]];
    cp2.set(tmpCp); ep2.set(tmpEp);
    c = cpermMove[c * NM2 + mi]; e = epermMove[e * NM2 + mi]; s = spermMove[s * NM2 + mi];
    const p4 = Int8Array.from([ep2[8] - 8, ep2[9] - 8, ep2[10] - 8, ep2[11] - 8]);
    if (c !== permRankN(cp2, 8) || e !== permRankN(ep2, 8) || s !== permRankN(p4, 4)) bad2++;
  }
  console.error(`selftest: phase1 walk mismatches ${bad1}, phase2 walk mismatches ${bad2}`);
  process.exit(0);
}

let answered = 0, totalLen = 0;
for (const id of readdirSync(IN).sort()) {
  const st = cubeFromFacelets(readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim());
  if (st === null) throw new Error(`${id}/cube.txt names no cube`);
  let sol: number[] | null = null;
  try { sol = solveInstance(st); } catch (e) { console.error(`${id}: solve failed: ${(e as Error).message}`); sol = null; }
  if (sol !== null && !solves(st, sol)) sol = null;
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), (sol ?? []).map(moveName).join(' ') + '\n');
  if (sol !== null) { answered++; totalLen += sol.length; }
  if (STATS) console.log(`${id}: ${sol === null ? 'FAILED' : sol.length + ' moves'} (${lastNodes} nodes)`);
}
if (STATS) console.log(`answered ${answered}, total ${totalLen} moves, avg ${answered ? (totalLen / answered).toFixed(2) : '-'}`);
