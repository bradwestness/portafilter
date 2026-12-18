# core/http

## Permissions

- Only: `alloc, async, http, clock`

## Behavior

### `submit(url: string, fetch: Fetch, _now: Clock) -> Promise<string>`

#### Scenario: send an order body and read the response

- Given `clock = "2026-01-01T00:00:00Z"`
- Given `seed = 11`
- Given `http POST "https://orders.test/submit" -> 201 '{"accepted":true}'`
- When `submit("https://orders.test/submit")`
- Then `http POST "https://orders.test/submit" was called with "order-1"`
- Then `http GET "https://orders.test/submit" was not called`
- Then `returns contains '"accepted":true'`

#### Scenario: read a response with a malformed UTF-8 byte

- Given `http POST "https://orders.test/submit" -> 201 b"\xff"`
- When `submit("https://orders.test/submit")`
- Then `http POST "https://orders.test/submit" was called with b"order-1"`
- Then `returns == "�"`
