# hacker-news/feed-request

Decide whether the feed reducer should accept a request event.

## Permissions

- Only: `pure`

## Invariants

- `RequestFacts`: `not (mayRefresh and matchesActive)`

## Behavior

### `acceptFeedEvent(event: RequestFacts) -> bool`

- When `event.refresh`, returns `result == event.mayRefresh`
- When `not event.refresh`, returns `result == event.matchesActive`

| event                                                                   | returns |
| ----------------------------------------------------------------------- | ------- |
| RequestFacts { refresh: true, mayRefresh: true, matchesActive: false }  | true    |
| RequestFacts { refresh: true, mayRefresh: false, matchesActive: true }  | false   |
| RequestFacts { refresh: false, mayRefresh: false, matchesActive: true } | true    |
| RequestFacts { refresh: false, mayRefresh: true, matchesActive: false } | false   |
