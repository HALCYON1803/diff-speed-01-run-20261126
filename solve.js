// diff-speed-01-run-20261126: a fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns byte-for-byte the patch makefun-diff 1.0.0's
// diffPatch({ old, new }) returns, and nothing else: same line split (cut
// after every '\n', a last line with no '\n' still a line), same common
// prefix then common suffix, same Myers greedy search in between (furthest
// x on each diagonal, deletion wins a tie, no candidate past either text's
// end, no edge-diagonal pruning, every equal run followed as far as it
// goes, first path to (N, M) wins), same patch (3 kept lines of context
// each side, runs at most 6 kept lines apart share a hunk, deletions
// before insertions in a run, a line with no trailing newline written with
// one and followed by a '%' line, identical texts give the header alone).
//
// Speed comes from turning the whole search into integer work:
//   - lines are interned once (Map<string, number>); a line id is
//     partId * 2 + (has trailing '\n' ? 0 : 1), so two lines are equal
//     exactly when their ids are equal, and a line comparison is one
//     integer comparison;
//   - the Myers V table lives in ONE flat Int32Array: V[d] sits at
//     [d*d, d*d + 2d], slot j = k + d holds the furthest x (old lines
//     consumed) on diagonal k at depth d, or -1 for a dead diagonal;
//   - the snake loop needs no bounds test: aId/bId are one slot longer
//     than the texts and carry sentinels (-1 / -2) at the first suffix
//     line's slot (or the spare slot when the suffix is empty), so the
//     loop `while (aId[ax + x] === bId[bx + y])` stops by itself at the
//     end of either text, the sentinels being unequal to every real id
//     and to each other;
//   - a fast path runs while every diagonal of the previous depth is
//     live and no x or y of it has reached its text's end (proved by
//     induction: then every predecessor is live and every deletion and
//     insertion is legal, so no fill and no guard is needed); the moment
//     a round's furthest x or y touches an end, or a diagonal dies, the
//     search falls back to the guarded safe path for good;
//   - the edit script is recovered by backtracking from (N, M),
//     recomputing each step's decision from the stored V with exactly
//     the forward rule, so no per-path history object is ever built.
//
// No allocation happens per (d, k) step: the search is a tight loop over
// the flat table, which is where the whole cost sits (about 7M steps a
// practice case, snakes averaging ~0.004 lines a step).

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The patch's first word, and the kept lines a hunk shows each side. */
const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // ---- split and intern -------------------------------------------------
  // parts[i] is line i without its '\n'; line i has a trailing '\n'
  // exactly when i < parts.length - 1. The text's line count drops the
  // last part when it is empty (the text ended in '\n').
  const oldParts = oldText.split('\n');
  const newParts = newText.split('\n');
  const n = oldParts.length - (oldParts[oldParts.length - 1] === '' ? 1 : 0);
  const m = newParts.length - (newParts[newParts.length - 1] === '' ? 1 : 0);

  const partIds = new Map();
  const aId = new Int32Array(n + 1);
  const bId = new Int32Array(m + 1);
  let nextPart = 0;
  // A line's trailing '\n' is decided by its index alone, so hoist the
  // last-part index out of both interning loops.
  const oldLast = oldParts.length - 1;
  const newLast = newParts.length - 1;
  for (let i = 0; i < n; i++) {
    const part = oldParts[i];
    let id = partIds.get(part);
    if (id === undefined) {
      id = nextPart++;
      partIds.set(part, id);
    }
    aId[i] = id * 2 + (i < oldLast ? 0 : 1);
  }
  for (let i = 0; i < m; i++) {
    const part = newParts[i];
    let id = partIds.get(part);
    if (id === undefined) {
      id = nextPart++;
      partIds.set(part, id);
    }
    bId[i] = id * 2 + (i < newLast ? 0 : 1);
  }

  // ---- common prefix, then common suffix of what is left ----------------
  let prefix = 0;
  while (prefix < n && prefix < m && aId[prefix] === bId[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aId[n - 1 - suffix] === bId[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;

  // Sentinels at the first suffix line's slot (the spare slot when the
  // suffix is empty): the snake loop stops there, never past either end.
  // Set only now that prefix/suffix are computed, so they read real ids.
  aId[n - suffix] = -1;
  bId[m - suffix] = -2;

  // ---- Myers forward search over the middle -----------------------------
  // V[d] at buf[d*d + (k + d)]: furthest x on diagonal k at depth d.
  // ax/bx shift middle indices back to whole-text line ids.
  const ax = prefix;
  const bx = prefix;
  let maxD = 1024;
  let buf = new Int32Array(maxD * maxD);

  // Depth 0: the snake from (0, 0) on diagonal 0.
  let x = 0;
  let y = 0;
  while (aId[ax + x] === bId[bx + y]) {
    x++;
    y++;
  }
  buf[0] = x;
  let D = x === N && y === M ? 0 : -1;
  let maxX = x;
  let maxY = y;
  let allLive = true;

  for (let d = 1; D < 0; d++) {
    if (d >= maxD) {
      const grown = maxD * 2;
      const next = new Int32Array(grown * grown);
      next.set(buf);
      buf = next;
      maxD = grown;
    }
    const base = d * d;
    const pbase = (d - 1) * (d - 1);
    let nxMaxX = 0;
    let nxMaxY = 0;
    let roundLive = true;
    if (allLive && maxX < N && maxY < M) {
      // Fast path: every predecessor is live and every step is legal.
      // The two edge predecessors never change inside this round, so
      // read them once instead of once per diagonal.
      const edgeInsX = buf[pbase];
      const edgeDelPrevX = buf[pbase + 2 * d - 2];
      for (let k = -d, j = 0; k <= d; k += 2, j += 2) {
        let x0;
        if (k === -d) x0 = edgeInsX;
        else if (k === d) x0 = edgeDelPrevX + 1;
        else {
          const prevX = buf[pbase + j - 2];
          const nextX = buf[pbase + j];
          x0 = prevX + 1 >= nextX ? prevX + 1 : nextX;
        }
        let xx = x0;
        let yy = x0 - k;
        while (aId[ax + xx] === bId[bx + yy]) {
          xx++;
          yy++;
        }
        buf[base + j] = xx;
        if (xx > nxMaxX) nxMaxX = xx;
        if (yy > nxMaxY) nxMaxY = yy;
        if (xx === N && yy === M) {
          D = d;
          break;
        }
      }
    } else {
      // Safe path: fill dead, then check every guard, as the reference does.
      buf.fill(-1, base, base + 2 * d + 1);
      for (let k = -d, j = 0; k <= d; k += 2, j += 2) {
        const prevX = k === -d ? -1 : buf[pbase + j - 2];
        const nextX = k === d ? -1 : buf[pbase + j];
        const canRemove = prevX >= 0 && prevX < N;
        const canAdd = nextX >= 0 && nextX - (k + 1) < M;
        if (!canRemove && !canAdd) {
          roundLive = false;
          continue;
        }
        const del = canRemove && (!canAdd || prevX + 1 >= nextX);
        const x0 = del ? prevX + 1 : nextX;
        let xx = x0;
        let yy = x0 - k;
        while (aId[ax + xx] === bId[bx + yy]) {
          xx++;
          yy++;
        }
        buf[base + j] = xx;
        if (xx > nxMaxX) nxMaxX = xx;
        if (yy > nxMaxY) nxMaxY = yy;
        if (xx === N && yy === M) {
          D = d;
          break;
        }
      }
    }
    maxX = nxMaxX;
    maxY = nxMaxY;
    // Once a round touches an end or loses a diagonal, stay guarded.
    allLive = roundLive && nxMaxX < N && nxMaxY < M;
  }

  // ---- backtrack: recompute each step from the stored V -----------------
  // Collected backwards (snake keeps, then the step's one edit), then
  // reversed, so the runs come out in forward order.
  const rev = [];
  x = N;
  y = M;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const base = (d - 1) * (d - 1);
    const j = k + d;
    const prevX = k === -d ? -1 : buf[base + j - 2];
    const nextX = k === d ? -1 : buf[base + j];
    const canRemove = prevX >= 0 && prevX < N;
    const canAdd = nextX >= 0 && nextX - (k + 1) < M;
    const del = canRemove && (!canAdd || prevX + 1 >= nextX);
    const x0 = del ? prevX + 1 : nextX;
    const snake = x - x0;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    if (del) {
      x = prevX;
      y = prevX - (k - 1);
    } else {
      x = nextX;
      y = nextX - (k + 1);
    }
  }
  // Depth 0's snake: the keeps before the first edit.
  if (x > 0) rev.push({ kind: KEEP, count: x });

  // ---- runs: prefix, middle (reversed), suffix, same kinds merged -------
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  for (let i = rev.length - 1; i >= 0; i--) pushRun(rev[i].kind, rev[i].count);
  pushRun(KEEP, suffix);

  // ---- change runs: deletions + insertions between two kept lines -------
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // ---- hunks: runs at most 2 * CONTEXT kept lines apart share one ------
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // ---- patch ------------------------------------------------------------
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const written = (op, parts, i) => {
    // Line i is parts[i], with '\n' exactly when i < parts.length - 1;
    // a line without one is written with one, followed by a '%' line.
    out.push(op + parts[i] + '\n');
    if (i >= parts.length - 1) out.push('%\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) written('=', oldParts, at);
      for (let i = 0; i < c.dels; i++) written('-', oldParts, c.o + i);
      for (let i = 0; i < c.ins; i++) written('+', newParts, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) written('=', oldParts, at);
  }
  return out.join('');
}
