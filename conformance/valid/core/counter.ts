type Counter = { readonly value: bigint };

export function increment(counter: Counter, delta: bigint): Counter {
  if (delta > 1000n - counter.value) {
    return { value: 1000n };
  }
  return { value: counter.value + delta };
}
