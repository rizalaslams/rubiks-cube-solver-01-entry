[![make.fun · rubiks-cube-solver-01](https://make.fun/badge/rubiks-cube-solver-01.svg)](https://make.fun/bounty/rubiks-cube-solver-01?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01)
[![rank](https://make.fun/badge/rubiks-cube-solver-01/rizalaslams/rubiks-cube-solver-01-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01)
[![reward](https://make.fun/badge/rubiks-cube-solver-01/rizalaslams/rubiks-cube-solver-01-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01)

# Rubik's Cube solver (make.fun, 6 December 2026)

Kociemba two-phase solver in one `main.ts` (Node 22, zero deps): reads each
instance's 54-facelet string from /input/<id>/cube.txt, writes a half-turn-metric
solution to /output/<id>/solution.txt. Node-budgeted (deterministic), BFS pruning
tables of 7.4 MB, practice score 663,744 vs house baseline 585,405.
