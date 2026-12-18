# core/store

## Permissions

- Only: `db, fs, io, rng`

## Behavior

### `mark(id: string, note: string, host: Host) -> string`

#### Scenario: persist the result and reuse the virtual host

- Given `db["order-1"] is absent`
- Given `fs["state/last.txt"] is absent`
- Given `seed = 81`
- When `mark("order-1", "receipt")`
- Then `returns == "new"`
- Then `stdout == "order-1"`
- Then `db["order-1"] == "paid"`
- Then `fs["state/last.txt"] == "receipt"`
- When `mark("order-1", "receipt")`
- Then `returns == "paid"`
- Then `stdout == ""`

#### Simulate (4 seeds, seed_start: 7)

- Given `db["order-1"] = "paid"`
- `mark("order-1", "receipt") == "paid"`

#### Simulate (4 seeds, seed_start: 9223372036854775804)

- Given `db["order-1"] is absent`
- `mark("order-1", "receipt") == "new"`
