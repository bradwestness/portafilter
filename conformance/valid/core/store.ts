type Host = {
  dbGet(key: string): string | null;
  dbSet(key: string, value: string): void;
  fsWrite(path: string, value: string): void;
  write(text: string): void;
  random(): number;
};

export function mark(id: string, note: string, host: Host): string {
  const existing = host.dbGet(id);
  if (existing !== null) return existing;
  const roll = host.random();
  if (roll < 0) return "unreachable";
  host.dbSet(id, "paid");
  host.fsWrite("state/last.txt", note);
  host.write(id);
  return "new";
}
