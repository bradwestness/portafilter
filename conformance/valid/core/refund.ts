export function canRefund(
  amount: bigint,
  captured: bigint,
  refunded: bigint,
): boolean {
  return amount > 0n && amount <= captured - refunded;
}

export function remainder(value: bigint): bigint {
  return value % 3n;
}
