# Sessions/TokenCache

Session token service exercising Core virtual clock control (`Given clock`, `When advance_clock`),
`Given fs[...] is absent`, `Given http ... -> timeout`, `Then stdout contains`, and stateful `#### Simulate` pre-state.

## Permissions
- Only: `alloc, db, fs, http, io, clock, rng`

## Behavior

### `validate_session(token: bytes) -> bytes`

Validates a cached session token against its expiry window and remote revocation check.

#### Scenario: token expires after advancing virtual clock and handles upstream timeout
- Given `clock = "2026-01-01T00:00:00Z"`
- Given `db["sess:tok1"] = '{"expires":"2026-01-01T00:05:00Z"}'`
- Given `fs["cache/revoked.txt"] is absent`
- Given `http GET "https://auth.test/check/tok1" -> timeout`
- When `validate_session("tok1")`
- Then `returns == "valid"`
- Then `stdout contains "tok1"`
- When `advance_clock(6m)`
- When `validate_session("tok1")`
- Then `returns == "expired"`

#### Simulate (10 seeds, seed_start: 100)
- Given `clock = "2026-01-01T00:00:00Z"`
- Given `db["sess:tok1"] = '{"expires":"2026-01-01T00:05:00Z"}'`
- `validate_session("tok1") == "valid"`
