import { verify } from "../mod.ts";
import { run } from "../src/process.ts";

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
  runFn: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-mix-budget-" });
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
    await runFn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("mixed-width i32 and i64 arithmetic proves under checked, unbounded, and bv modes", async () => {
  await inTemp({
    "checked.ts.v.md": `# MixedChecked

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`widen_add(a: i32, b: i64) -> i64\`
- Given \`-1000 <= b and b <= 1000\`
- Returns \`result == a + b\`

| a | b | returns |
| --- | --- | --- |
| 2147483647 | 1000 | 2147484647 |
| -2147483648 | -1000 | -2147484648 |

### \`narrow_sum(a: i64, b: i32) -> i32\`
- Given \`0 <= a and a <= 1000\`
- Given \`0 <= b and b <= 1000\`
- Returns \`result == a + b\`
`,
    "checked.ts": `type i32 = bigint;
type i64 = bigint;

export function widen_add(a: i32, b: i64): i64 {
  return a + b;
}

export function narrow_sum(a: i64, b: i32): i32 {
  return a + b;
}
`,
    "unbounded.js.v.md": `# MixedUnbounded

## Permissions
- Only: \`pure\`

## Limits
- Overflow: unbounded

## Behavior

### \`diff(a: i32, b: i64) -> i64\`
- Given \`-1000000 <= b and b <= 1000000\`
- Returns \`result == b - a\`
`,
    "unbounded.js": `/**
 * @typedef {bigint} i32
 * @typedef {bigint} i64
 */

/**
 * @param {i32} a
 * @param {i64} b
 * @returns {i64}
 */
export function diff(a, b) {
  return b - a;
}
`,
    "wrap.ts.v.md": `# MixedBv

## Permissions
- Only: \`pure\`

## Limits
- Overflow: bv

## Behavior

### \`wrap_add(a: i32, b: i64) -> i64\`
- Returns \`result == a + b\`
`,
    "wrap.ts": `type i32 = bigint;
type i64 = bigint;

export function wrap_add(a: i32, b: i64): i64 {
  return BigInt.asIntN(64, a + b);
}
`,
  }, async (dir) => {
    const report = await verify([
      `${dir}/checked.ts.v.md`,
      `${dir}/unbounded.js.v.md`,
      `${dir}/wrap.ts.v.md`,
    ]);
    equal(report.passed, true);
    equal(report.summary.specs_checked, 3);
    equal(report.summary.proofs_proved, 4);
    equal(report.summary.examples_checked, 2);
  });
});

Deno.test("mixed-width overflow refutes i64 widening, i32 narrowing, and i32 subexpression overflow", async () => {
  await inTemp({
    "wide_overflow.ts.v.md": `# WideOverflow

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`add_unbounded_b(a: i32, b: i64) -> i64\`
- Returns \`result == a + b\`
`,
    "wide_overflow.ts": `type i32 = bigint;
type i64 = bigint;

export function add_unbounded_b(a: i32, b: i64): i64 {
  return a + b;
}
`,
    "narrow_overflow.ts.v.md": `# NarrowOverflow

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`bad_narrow(a: i64, b: i32) -> i32\`
- Given \`0 <= a and a <= 3000000000\`
- Given \`0 <= b and b <= 10\`
- Returns \`result == a + b\`
`,
    "narrow_overflow.ts": `type i32 = bigint;
type i64 = bigint;

export function bad_narrow(a: i64, b: i32): i32 {
  return a + b;
}
`,
    "i32_sub.ts.v.md": `# I32SubOverflow

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`inc_then_add(a: i32, b: i64) -> i64\`
- Given \`b == 0\`
- Returns \`result == a + 1\`
`,
    "i32_sub.ts": `type i32 = bigint;
type i64 = bigint;

export function inc_then_add(a: i32, b: i64): i64 {
  return (a + 1n) + b;
}
`,
  }, async (dir) => {
    const wide = await verify([`${dir}/wide_overflow.ts.v.md`]);
    equal(wide.passed, false);
    equal(wide.stage, "proof");
    equal(
      wide.diagnostics[0]?.message,
      "Integer operation overflows signed i64.",
    );

    const narrow = await verify([`${dir}/narrow_overflow.ts.v.md`]);
    equal(narrow.passed, false);
    equal(narrow.stage, "proof");
    equal(
      narrow.diagnostics[0]?.message,
      "Return value exceeds signed i32.",
    );

    const sub = await verify([`${dir}/i32_sub.ts.v.md`]);
    equal(sub.passed, false);
    equal(sub.stage, "proof");
    equal(
      sub.diagnostics[0]?.message,
      "Integer operation overflows signed i32.",
    );
  });
});

Deno.test("resource budget gate enforces Steps and Operations at stage budget before scenario", async () => {
  await inTemp({
    "ok.ts.v.md": `# BudgetOk

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked
- Steps: <= 5

## Behavior

### \`poly(x: i64) -> i64\`
- Given \`-1000 <= x and x <= 1000\`
- Returns \`result == x * x + x * 2 + 1\`
`,
    "ok.ts": `export function poly(x: bigint): bigint {
  return x * x + x * 2n + 1n;
}
`,
    "exceeds.ts.v.md": `# BudgetExceeds

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked
- Steps: <= 3

## Behavior

### \`poly(x: i64) -> i64\`
- Given \`-1000 <= x and x <= 1000\`
- Returns \`result == x * x + x * 2 + 1\`

| x | returns |
| --- | --- |
| 2 | 999 |
`,
    "exceeds.ts": `export function poly(x: bigint): bigint {
  return x * x + x * 2n + 1n;
}
`,
    "scalar_budget.js.v.md": `# ScalarBudget

## Permissions
- Only: \`pure\`

## Limits
- Operations: <= 2

## Behavior

### \`classify(x: f64) -> string\`
- When \`x > 0\`, returns \`result == "pos"\`
- When \`x <= 0\`, returns \`result == "nonpos"\`
- When \`not (x > 0 or x <= 0)\`, returns \`result == "nan"\`
`,
    "scalar_budget.js": `/**
 * @param {number} x
 * @returns {string}
 */
export function classify(x) {
  if (x > 0) return "pos";
  if (x <= 0) return "nonpos";
  return "nan";
}
`,
  }, async (dir) => {
    const ok = await verify([`${dir}/ok.ts.v.md`]);
    equal(ok.passed, true);

    const exceeds = await verify([`${dir}/exceeds.ts.v.md`]);
    equal(exceeds.passed, false);
    equal(exceeds.stage, "budget");
    equal(exceeds.summary.proofs_proved, 1);
    equal(exceeds.summary.examples_checked, 0);

    const scalar = await verify([`${dir}/scalar_budget.js.v.md`]);
    equal(scalar.passed, false);
    equal(scalar.stage, "budget");
  });
});

Deno.test("budget ceilings inherit and narrow monotonically across _directory.ts.v.md", async () => {
  await inTemp({
    "sub/_directory.ts.v.md": `# SubDir

## Limits
- Operations: <= 3
`,
    "sub/inherited_fail.ts.v.md": `# InheritedFail

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked

## Behavior

### \`poly(x: i64) -> i64\`
- Given \`-100 <= x and x <= 100\`
- Returns \`result == x * x + x * 2 + 1\`
`,
    "sub/inherited_fail.ts": `export function poly(x: bigint): bigint {
  return x * x + x * 2n + 1n;
}
`,
    "sub/narrow_ok.js.v.md": `# NarrowOk

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked
- Operations: <= 2

## Behavior

### \`inc(x: i64) -> i64\`
- Given \`-100 <= x and x <= 100\`
- Returns \`result == x + 1\`
`,
    "sub/narrow_ok.js": `/**
 * @param {bigint} x
 * @returns {bigint}
 */
export function inc(x) {
  return x + 1n;
}
`,
    "sub/widen_fail.ts.v.md": `# WidenFail

## Permissions
- Only: \`pure\`

## Limits
- Operations: <= 10

## Behavior

### \`id(x: i64) -> i64\`
- Returns \`result == x\`
`,
    "sub/widen_fail.ts": `export function id(x: bigint): bigint {
  return x;
}
`,
  }, async (dir) => {
    const inherited = await verify([`${dir}/sub/inherited_fail.ts.v.md`]);
    equal(inherited.passed, false);
    equal(inherited.stage, "budget");

    const narrow = await verify([`${dir}/sub/narrow_ok.js.v.md`]);
    equal(narrow.passed, true);

    const widen = await verify([`${dir}/sub/widen_fail.ts.v.md`]);
    equal(widen.passed, false);
    equal(widen.stage, "parse");
  });
});

Deno.test("CLI verify --json reports stage budget failure and passing mutable/array/mixed-width specs", async () => {
  await inTemp({
    "ok.ts.v.md": `# CliBundle

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked
- Steps: <= 4

## Behavior

### \`add(a: i32, b: i64) -> i64\`
- Given \`-10 <= b and b <= 10\`
- Returns \`result == a + b\`
`,
    "ok.ts": `type i32 = bigint;
type i64 = bigint;

export function add(a: i32, b: i64): i64 {
  return a + b;
}
`,
    "over.ts.v.md": `# CliBudgetFail

## Permissions
- Only: \`pure\`

## Limits
- Overflow: checked
- Steps: <= 1

## Behavior

### \`add(a: i32, b: i64) -> i64\`
- Given \`-10 <= b and b <= 10\`
- Returns \`result == a + b\`
`,
    "over.ts": `type i32 = bigint;
type i64 = bigint;

export function add(a: i32, b: i64): i64 {
  return a + b;
}
`,
  }, async (dir) => {
    const cli = new URL("../cli.ts", import.meta.url).pathname;
    const passOut = await run("deno", [
      "run",
      "--allow-read",
      "--allow-write",
      "--allow-run=deno,z3",
      cli,
      "verify",
      "--json",
      `${dir}/ok.ts.v.md`,
    ]);
    equal(passOut.success, true);
    const passJson = JSON.parse(passOut.stdout);
    equal(passJson.passed, true);
    equal(passJson.stage, "ok");

    const failOut = await run("deno", [
      "run",
      "--allow-read",
      "--allow-write",
      "--allow-run=deno,z3",
      cli,
      "verify",
      "--json",
      `${dir}/over.ts.v.md`,
    ]);
    equal(failOut.success, false);
    const failJson = JSON.parse(failOut.stdout);
    equal(failJson.passed, false);
    equal(failJson.stage, "budget");
  });
});
