# core/unit

## Limits

- Overflow: checked

## Behavior

### `discard(_label: string, _hint: f64) -> unit`

| seed | _hint  | _label       | stdout |
| ---- | ------ | ------------ | ------ |
| 42   | -0x2A  | 'line\nnext' | ''     |
| 12   | 10_000 | "a\x7cb"     | ""     |
