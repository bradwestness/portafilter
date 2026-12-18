# hacker-news/read-response

Read the final HTTP response through the supplied fetch and record when the
response body was read.

The adapter passes a parsed URL to the injected HTTP client.

## Permissions

- Only: `alloc`, `async`, `http`, `clock`

## Behavior

### `readResponse(url: string, request: Fetch, now: Clock) -> Promise<Observation>`

#### Scenario: a response records the virtual clock

- Given `http GET "https://news.test/feed" -> 200 "ready"`
- Given `http GET "https://news.test/feed" -> 503 "busy"`
- Given `clock = "2026-01-01T00:00:00Z"`
- When `readResponse("https://news.test/feed")`
- Then `returns == { status: 200, body: "ready", readAt: 1767225600000 }`
- Then `http GET "https://news.test/feed" was called`
- When `advance_clock(2s)`
- When `readResponse("https://news.test/feed")`
- Then `returns == { status: 503, body: "busy", readAt: 1767225602000 }`

#### Simulate (3 seeds, seed_start: 12)

- Given `http GET "https://news.test/feed" -> 200 "ready"`
- Given `clock = "2026-01-01T00:00:00Z"`
- `readResponse("https://news.test/feed").status == 200`
