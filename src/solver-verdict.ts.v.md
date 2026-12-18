# solver-verdict

Classify one complete Z3 verdict before using it to report a proof result.

## Constants

- `SAT = "sat"`
- `UNSAT = "unsat"`

## Behavior

### `solverVerdict(token: string) -> Verdict`

- When `token == SAT`, returns `result == "satisfiable"`
- When `token == UNSAT`, returns `result == "proved"`
- When `token != SAT and token != UNSAT`, returns `result == "unknown"`

| token     | returns       |
| --------- | ------------- |
| SAT       | "satisfiable" |
| UNSAT     | "proved"      |
| "unknown" | "unknown"     |
