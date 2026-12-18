import type { Scalar, SpecialNumber } from "./model.ts";

function nextUp(value: number): number {
  if (value === 0) return Number.MIN_VALUE;
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  const bits = bytes.getBigUint64(0);
  bytes.setBigUint64(0, bits + (value > 0 ? 1n : -1n));
  return bytes.getFloat64(0);
}

/** A representative for every nonempty interval and each literal point. */
export function orderedNumbers(points: Iterable<Scalar>): number[] {
  const sorted = [...points].filter((value): value is number =>
    typeof value === "number"
  )
    .sort((left, right) => left - right);
  const partitions = [-Infinity];
  for (const [index, value] of sorted.entries()) {
    partitions.push(value);
    const next = sorted[index + 1];
    const representative = nextUp(value);
    if (next === undefined || representative < next) {
      partitions.push(representative);
    }
  }
  partitions.push(NaN);
  return partitions;
}

/** JSON has no native representation for these concrete JavaScript numbers. */
export function witnessScalar(value: Scalar): Scalar | SpecialNumber {
  if (typeof value !== "number" || Number.isFinite(value)) return value;
  return {
    number: Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity",
  };
}
