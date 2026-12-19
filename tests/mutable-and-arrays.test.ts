import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }.`,
    );
  }
}

async function inTemp(
  files: Record<string, string>,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-mut-arr-" });
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}\n");
    for (const [name, content] of Object.entries(files)) {
      const target = `${dir}/${name}`;
      const slash = target.lastIndexOf("/");
      if (slash > dir.length) {
        await Deno.mkdir(target.slice(0, slash), { recursive: true });
      }
      await Deno.writeTextFile(target, content);
    }
    await run(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("mutable record proves exit invariants and old(...) frame conditions in TypeScript", async () => {
  await inTemp({
    "account.ts.v.md": `# Account

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Invariants
- \`Account\`: \`balance >= 0 and balance <= limit\`

## Behavior

### \`deposit(acct: mut Account, amount: i64) -> unit\`
- Given \`amount >= 0\`
- Given \`acct.balance + amount <= acct.limit\`
- Returns \`acct.balance == old(acct.balance) + amount\`
- Returns \`acct.limit == old(acct.limit)\`

| acct | amount |
| --- | --- |
| { balance: 10, limit: 100 } | 25 |
`,
    "account.ts": `type Account = {
  balance: bigint;
  readonly limit: bigint;
};

export function deposit(acct: Account, amount: bigint): void {
  acct.balance = acct.balance + amount;
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/account.ts.v.md`]);
    equal(report.passed, true);
    equal(report.summary.proofs_proved, 3);
    equal(report.summary.examples_checked, 1);
  });
});

Deno.test("mutable record proves branching withdraw in checked JavaScript with old(...)", async () => {
  await inTemp({
    "wallet.js.v.md": `# Wallet

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Invariants
- \`Wallet\`: \`balance >= 0 and balance <= limit\`

## Behavior

### \`withdraw(w: mut Wallet, amount: i64) -> bool\`
- Given \`amount >= 0\`
- When \`amount <= w.balance\`, returns \`result == true and w.balance == old(w.balance) - amount and w.limit == old(w.limit)\`
- When \`amount > w.balance\`, returns \`result == false and w.balance == old(w.balance) and w.limit == old(w.limit)\`

| w | amount | returns |
| --- | --- | --- |
| { balance: 50, limit: 100 } | 20 | true |
| { balance: 10, limit: 100 } | 20 | false |
`,
    "wallet.js": `/**
 * @typedef {{ balance: bigint, readonly limit: bigint }} Wallet
 */

/**
 * @param {Wallet} w
 * @param {bigint} amount
 * @returns {boolean}
 */
export function withdraw(w, amount) {
  if (amount > w.balance) {
    return false;
  }
  w.balance = w.balance - amount;
  return true;
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/wallet.js.v.md`]);
    equal(report.passed, true);
    equal(report.summary.proofs_proved, 3);
    equal(report.summary.examples_checked, 2);
  });
});

Deno.test("broken frame condition on a mutable record fails proof with a witness", async () => {
  await inTemp({
    "broken.ts.v.md": `# BrokenFrame

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Invariants
- \`Account\`: \`balance >= 0 and balance <= limit\`

## Behavior

### \`deposit(acct: mut Account, amount: i64) -> unit\`
- Given \`amount >= 0 and amount <= 10\`
- Given \`acct.balance + amount <= acct.limit\`
- Given \`acct.limit <= 1000\`
- Returns \`acct.balance == old(acct.balance) + amount\`
- Returns \`acct.limit == old(acct.limit)\`
`,
    "broken.ts": `type Account = {
  balance: bigint;
  limit: bigint;
};

export function deposit(acct: Account, amount: bigint): void {
  acct.balance = acct.balance + amount;
  acct.limit = acct.limit + 1n;
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/broken.ts.v.md`]);
    equal(report.passed, false);
    equal(report.stage, "proof");
    equal(
      report.diagnostics[0]?.message,
      "Z3 found an input that violates the integer contract.",
    );
    equal(report.diagnostics[0]?.witness?.kind, "smt");
  });
});

Deno.test("mutable record mutation violating exit invariant is refuted by Z3", async () => {
  await inTemp({
    "badinv.ts.v.md": `# BadExitInvariant

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Invariants
- \`Account\`: \`balance >= 0\`

## Behavior

### \`debit(acct: mut Account, amount: i64) -> unit\`
- Given \`amount >= 0 and amount <= 100\`
- Given \`acct.balance <= 1000\`
- Returns \`acct.balance == old(acct.balance) - amount\`
`,
    "badinv.ts": `type Account = {
  balance: bigint;
};

export function debit(acct: Account, amount: bigint): void {
  acct.balance = acct.balance - amount;
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/badinv.ts.v.md`]);
    equal(report.passed, false);
    equal(report.stage, "proof");
    equal(
      report.diagnostics[0]?.message,
      "Z3 found an input that violates the Account exit invariant on acct.",
    );
  });
});

Deno.test("old(...) in Given precondition fails parsing and mutable aliasing fails check", async () => {
  await inTemp({
    "badold.ts.v.md": `# BadOld

## Permissions
- Only: \`pure\`

## Behavior

### \`step(c: mut Counter) -> unit\`
- Given \`old(c.value) >= 0\`
- Returns \`c.value >= 0\`
`,
    "badold.ts": `type Counter = { value: bigint };
export function step(c: Counter): void {
  c.value = c.value + 1n;
}
`,
    "alias.ts.v.md": `# Alias

## Permissions
- Only: \`pure\`

## Behavior

### \`swap(a: mut Counter, b: mut Counter) -> unit\`
- Returns \`a.value == old(b.value)\`
`,
    "alias.ts": `type Counter = { value: bigint };
export function swap(a: Counter, b: Counter): void {
  a.value = b.value;
}
`,
  }, async (dir) => {
    const oldReport = await verify([`${dir}/badold.ts.v.md`]);
    equal(oldReport.passed, false);
    equal(oldReport.stage, "parse");

    const aliasReport = await verify([`${dir}/alias.ts.v.md`]);
    equal(aliasReport.passed, false);
    equal(aliasReport.stage, "check");
  });
});

Deno.test("bounded arrays prove len, load, and forall and run buf(...) fuzzing in TypeScript", async () => {
  await inTemp({
    "head.ts.v.md": `# Head

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`first_nonneg(xs: Array<i64>) -> i64\`
- Given \`forall(i, 0, len(xs), load(xs, i) >= 0)\`
- When \`is_empty(xs)\`, returns \`result == 0\`
- When \`not is_empty(xs)\`, returns \`result == load(xs, 0) and result >= 0\`

| xs | returns |
| --- | --- |
| [] | 0 |
| [7, 2, 9] | 7 |

#### Fuzz (10 runs, \`xs\`: buf(0..=8, 0..=100))
- \`first_nonneg(xs) >= 0\`
- \`len(xs) == 0 implies first_nonneg(xs) == 0\`
`,
    "head.ts": `export function first_nonneg(xs: readonly bigint[]): bigint {
  if (BigInt(xs.length) === 0n) return 0n;
  return xs[0]!;
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/head.ts.v.md`]);
    equal(report.passed, true);
    equal(report.summary.proofs_proved, 2);
    equal(report.summary.examples_checked, 2);
    equal(report.summary.fuzz_runs, 10);
  });
});

Deno.test("List<i32> array proofs and buf(...) fuzzing work in checked JavaScript", async () => {
  await inTemp({
    "at.js.v.md": `# ArrayAt

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`at_index(xs: List<i32>, idx: i32) -> i32\`
- Given \`0 <= idx and idx < len(xs)\`
- Returns \`result == load(xs, idx)\`

#### Case: middle element
- \`xs\`: \`[10, -4, 99]\`
- \`idx\`: \`1\`
- \`returns\`: \`-4\`

#### Fuzz (8 runs, \`xs\`: buf(4..=8, -20..=20), \`idx\`: i32(0..=3))
- \`at_index(xs, idx) >= -20 and at_index(xs, idx) <= 20\`
`,
    "at.js": `/**
 * @typedef {bigint} i32
 */

/**
 * @param {readonly i32[]} xs
 * @param {i32} idx
 * @returns {i32}
 */
export function at_index(xs, idx) {
  return xs[Number(idx)];
}
`,
  }, async (dir) => {
    const report = await verify([`${dir}/at.js.v.md`]);
    equal(report.passed, true);
    equal(report.summary.proofs_proved, 1);
    equal(report.summary.examples_checked, 1);
    equal(report.summary.fuzz_runs, 8);
  });
});

Deno.test("out-of-bounds array load and failing buf(...) fuzz produce structured array witnesses", async () => {
  await inTemp({
    "oob.ts.v.md": `# Oob

## Permissions
- Only: \`pure\`

## Behavior

### \`first(xs: Array<i64>) -> i64\`
- Returns \`result == result\`
`,
    "oob.ts": `export function first(xs: readonly bigint[]): bigint {
  return xs[0]!;
}
`,
    "badfuzz.ts.v.md": `# BadBufFuzz

## Permissions
- Only: \`pure\`

## Behavior

### \`first_or_zero(xs: Array<i64>) -> i64\`
- When \`is_empty(xs)\`, returns \`result == 0\`
- When \`not is_empty(xs)\`, returns \`result == load(xs, 0)\`

#### Fuzz (6 runs, \`xs\`: buf(1..=4, -10..=10))
- \`first_or_zero(xs) >= 0\`
`,
    "badfuzz.ts":
      `export function first_or_zero(xs: readonly bigint[]): bigint {
  if (BigInt(xs.length) === 0n) return 0n;
  return xs[0]!;
}
`,
  }, async (dir) => {
    const oob = await verify([`${dir}/oob.ts.v.md`]);
    equal(oob.passed, false);
    equal(oob.stage, "proof");
    equal(oob.diagnostics[0]?.message, "Array index can be out of bounds.");
    equal(Array.isArray(oob.diagnostics[0]?.witness?.inputs?.xs), true);

    const fuzz = await verify([`${dir}/badfuzz.ts.v.md`]);
    equal(fuzz.passed, false);
    equal(fuzz.stage, "scenario");
    equal(fuzz.diagnostics[0]?.witness?.kind, "fuzz");
    equal(fuzz.diagnostics[0]?.witness?.seed, 0);
    equal(fuzz.diagnostics[0]?.witness?.inputs?.xs, ["-10"]);
  });
});
