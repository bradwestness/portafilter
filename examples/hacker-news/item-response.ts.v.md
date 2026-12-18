# hacker-news/item-response

Classify a final response from the Hacker News item API after the retry policy runs.

## Permissions

- Only: `pure`

## Behavior

### `itemResponse(status: number) -> ItemResponse`

- When `status == 200`, returns `result == "decode"`
- When `status == 404`, returns `result == "missing"`
- When `status != 200 and status != 404`, returns `result == "unavailable"`

| status | returns       |
| ------ | ------------- |
| 200    | "decode"      |
| 404    | "missing"     |
| 503    | "unavailable" |
