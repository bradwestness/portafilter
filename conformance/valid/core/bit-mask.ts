type i32 = bigint;

export function next(value: i32): i32 {
  return BigInt.asIntN(32, value + 1n);
}

export function mask(value: i32, keep: i32): i32 {
  return value & keep;
}
