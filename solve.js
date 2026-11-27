// A faster drop-in for makefun-diff 1.0.0 (MIT, make.fun's own line diff, derived from jsdiff 9.0.0).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for { old, new }: make.fun's own
// patch, as one JSON string. The rule, from the reference's header:
//   Lines. A text is cut after every "\n" (the only separator; a "\r" is part of its line), and a last
//   line with no "\n" is a line too. Two lines are equal when they are the same code units, their "\n"
//   (or its absence) included.
//   The edit script. The lines both texts share at their start are kept (the longest common prefix),
//   then the lines both share at their end, of the lines left (the longest common suffix). Between
//   them, Myers's greedy search runs from the first lines: for d = 0, 1, 2, ... edits and each diagonal
//   k = x - y from -d to d in steps of 2, the furthest point a path of d edits reaches on k is either
//   one old line past the furthest (d-1)-point on diagonal k - 1 (a deletion) or one new line past the
//   furthest (d-1)-point on diagonal k + 1 (an insertion), whichever lies further into the old text,
//   and the deletion when both reach the same point; a move past the end of either text is no
//   candidate, and jsdiff's pruning of diagonals at the edges is not done. From that point the path
//   keeps every line equal in both texts as far as it can. The first path to reach the ends of both
//   texts is the edit script.
//   The patch. A first line "makefun-diff/1 old=<N> new=<M> hunks=<H> deleted=<D> inserted=<I>", then
//   each hunk: "@ <os> <ol> <ns> <nl>", then one line per line it covers: "=" kept, "-" deleted,
//   "+" inserted. Each run of changes lists its deletions, then its insertions. A hunk holds every
//   change run with up to 3 kept lines before and after it, and two runs with at most 6 kept lines
//   between them share a hunk. A line that ends its file without a newline is written with one and
//   followed by a line "%". Identical texts are the first line alone, hunks=0.
//
// What is faster here, and what is not changed:
//   - The reference keeps one path object per (d, k) cell, each a linked list of run components, and
//     compares lines as strings. This keeps the V array per depth (one Int32Array each) and backtracks
//     once at the end. The move chosen at every cell is the same (same candidates, same guards, same
//     deletion-wins-ties rule), so the edit script is the same.
//   - Lines are interned to integer ids through one Map (equality is only ever tested old-vs-new),
//     so the search's inner loop compares ints, not strings.
//   - The patch is written by the same code as the reference's, line for line.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** Intern the lines of a and b to integer ids through one Map. */
function intern(a, b) {
  const map = new Map();
  const A = new Int32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const s = a[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    A[i] = id;
  }
  const B = new Int32Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const s = b[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    B[i] = id;
  }
  return [A, B];
}

/**
 * The runs of the edit script of A[0..n) into B[0..m): [{ kind, count }], in order, by the header's
 * rule. Vs[d] is the V array after depth d (index k + d, the post-snake x, or -1 when that diagonal
 * was out of range or unreachable); backtrack() walks it back to the start.
 */
function editRuns(A, B, n, m) {
  const Vs = [];
  // d = 0: the initial snake from (0, 0).
  const v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) {
    x++;
    y++;
  }
  v0[0] = x;
  Vs.push(v0);
  if (x === n && y === m) return [];
  const maxD = n + m;
  for (let d = 1; d <= maxD; d++) {
    const v = new Int32Array(2 * d + 1);
    v.fill(-1);
    const prev = Vs[d - 1];
    const lo = d - 1;
    // The two edge diagonals take one candidate each; the interior takes both, always in range.
    let k = -d;
    let rightX = prev[0];
    if (rightX >= 0 && rightX + d <= m) {
      let nx = rightX;
      let ny = nx - k;
      while (nx < n && ny < m && A[nx] === B[ny]) {
        nx++;
        ny++;
      }
      v[0] = nx;
      if (nx === n && ny === m) {
        Vs.push(v);
        return backtrack(Vs, n, m, d, k);
      }
    }
    for (k = -d + 2; k <= d - 2; k += 2) {
      const downX = prev[k - 1 + lo];
      const rightX2 = prev[k + 1 + lo];
      const canDel = downX >= 0 && downX < n;
      const canIns = rightX2 >= 0 && rightX2 - k <= m;
      let nx;
      if (canDel && canIns) nx = downX + 1 >= rightX2 ? downX + 1 : rightX2;
      else if (canDel) nx = downX + 1;
      else if (canIns) nx = rightX2;
      else continue;
      let ny = nx - k;
      while (nx < n && ny < m && A[nx] === B[ny]) {
        nx++;
        ny++;
      }
      v[k + d] = nx;
      if (nx === n && ny === m) {
        Vs.push(v);
        return backtrack(Vs, n, m, d, k);
      }
    }
    k = d;
    const downX = prev[2 * lo];
    if (downX >= 0 && downX < n) {
      let nx = downX + 1;
      let ny = nx - k;
      while (nx < n && ny < m && A[nx] === B[ny]) {
        nx++;
        ny++;
      }
      v[2 * d] = nx;
      if (nx === n && ny === m) {
        Vs.push(v);
        return backtrack(Vs, n, m, d, k);
      }
    }
    Vs.push(v);
  }
  throw new Error('diff: the search ended without reaching both ends');
}

/** The runs back from the end (depth D, diagonal kEnd) to the start, in order. */
function backtrack(Vs, n, m, D, kEnd) {
  const runs = [];
  let d = D;
  let k = kEnd;
  let x = Vs[D][kEnd + D];
  while (d > 0) {
    const prev = Vs[d - 1];
    const lo = d - 1;
    const downX = k - 1 >= -lo && k - 1 <= lo ? prev[k - 1 + lo] : -1;
    const rightX = k + 1 >= -lo && k + 1 <= lo ? prev[k + 1 + lo] : -1;
    const canDel = downX >= 0 && downX < n;
    const canIns = rightX >= 0 && rightX - k <= m;
    let isDel;
    if (canDel && canIns) isDel = downX + 1 >= rightX;
    else isDel = canDel;
    let prevX;
    let prevK;
    if (isDel) {
      prevK = k - 1;
      prevX = downX;
    } else {
      prevK = k + 1;
      prevX = rightX;
    }
    // The move ends at (mx, my); the snake runs from there to (x, y).
    const mx = isDel ? prevX + 1 : prevX;
    const keep = x - mx;
    if (keep > 0) runs.push({ kind: KEEP, count: keep });
    runs.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    x = prevX;
    k = prevK;
    d--;
  }
  // d = 0: the initial snake from (0, 0) to (x, x).
  if (x > 0) runs.push({ kind: KEEP, count: x });
  runs.reverse();
  // Merge adjacent runs of one kind, as the reference's path objects do when they extend.
  const merged = [];
  for (const r of runs) {
    const last = merged.at(-1);
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else merged.push({ kind: r.kind, count: r.count });
  }
  return merged;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const a = splitLines(input.old);
  const b = splitLines(input.new);
  const n = a.length;
  const m = b.length;
  const [A, B] = intern(a, b);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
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
    let c = changes.at(-1);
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

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}
