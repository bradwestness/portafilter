export function isPrintableSegment(value: string): boolean {
  if (value.length === 0 || /[^\x20-\x7e]/.test(value)) return false;
  return true;
}

export function matches(value: string): boolean {
  if (value.startsWith("a") && value.includes("-") && value.endsWith("z")) {
    return true;
  }
  return false;
}

export function hasPair(value: string): boolean {
  if (value.length === 2) return true;
  return false;
}
