# Diff two texts faster — flat-V Myers, 2.6x the house baseline

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/HALCYON1803/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/HALCYON1803/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns byte-for-byte
the same patch as the house baseline on every input, in less CPU time.

## Measured

- Practice set (4 cases, 21,584–31,525 old lines each, Myers depth
  D 3,477–3,979): **4/4 answers byte-identical** to the reference
  `expected.json` (checked through the real `node main.ts` driver).
- CPU time on the practice set, median of 5 runs each, same process,
  alternating order: this entry **1,228 ms** vs house baseline
  **3,155 ms** — **2.57x faster** (per-case median ratios 2.50–3.12x;
  a 3-rep run gave 1,449 ms vs 3,169 ms, 2.19x).
- Total wall time for the 4 practice cases through the driver:
  **1.74 s** (budget 10 s).
- Fuzz: **143 cases, 0 mismatches** vs `diffPatch` — 19 hand-picked
  edge cases (empty texts, identical texts, 1-line texts, `\n`-only,
  CRLF lines losing/gaining `\r`, repeated-line runs growing and
  shrinking, full reversal), 120 random small cases, and 4 full-size
  cases from the kit's own generator.
- V buffer peaks at 64 MiB (maxD 4096, `4096^2 x 4 B`); observed peak
  RSS running all 4 practice cases in one process was ~142 MB, far
  under the 1024 MB limit.

## Design

- **Intern lines, compare ints.** Every distinct line part gets one id
  (`partId * 2 + newline flag`); a line comparison is a single integer
  comparison, and the snake loop never touches a string.
- **One flat V table.** Myers' V lives in a single `Int32Array`:
  `V[d]` at `[d*d, d*d + 2d]`, slot `k + d` = furthest x on diagonal
  `k` at depth `d` (or `-1` for a dead diagonal). No per-path history
  objects are ever built; the script is recovered by backtracking from
  `(N, M)` and recomputing each step from the stored V with exactly the
  forward rule.
- **Sentinel snakes, no bounds tests.** The id arrays are one slot
  longer than the texts and carry sentinels (`-1` / `-2`) at the first
  suffix line's slot, so `while (aId[ax+x] === bId[bx+y])` stops by
  itself at either text's end.
- **Fast path with a proof, safe path as fallback.** While every
  diagonal of the previous depth is live and none of its x or y has
  reached its text's end, every predecessor is live and every deletion
  and insertion is legal (induction), so the loop skips the fill and
  all guards. The moment a round touches an end or loses a diagonal,
  the search switches to the fully guarded path for good.
- **Exact tie-break, exact patch.** Deletion wins when it reaches as
  far as insertion (`prevX + 1 >= nextX`); no edge diagonal is pruned;
  the first path to `(N, M)` in `(d, k)` order wins; hunks carry 3
  kept lines of context each side, runs at most 6 kept lines apart
  share a hunk, deletions precede insertions, and a line with no
  trailing newline is written with one followed by a `%` line.

## Verification

```sh
# practice set, byte-identical answers
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<tmp> node main.ts
# then compare <tmp>/answers.json with <kit>/practice/reference/expected.json
```

`main.ts` is the kit's driver unchanged (reads `/input/cases.json`,
writes `/output/answers.json`, `--no-incremental-marking` set before
`solve.js` is imported). `solve.js` is dependency-free, allocates its
V buffer per case, and caches nothing between cases.

## Files

- `solve.js` — the fast drop-in (`export function run(input)`).
- `main.ts` — the harness driver.
- `package.json` — `{"type": "module"}`.
- `LICENSE` — MIT (as written by `makefun init`).
