import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }.`,
    );
  }
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-js-parity-" });
  try {
    await Deno.writeTextFile(`${dir}/deno.json`, "{}");
    return await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("checked JavaScript supports unit/void returns and finite string union state machines", async () => {
  await withTemp(async (dir) => {
    const unitSpec = `${dir}/discard.js.v.md`;
    await Deno.writeTextFile(
      unitSpec,
      [
        "# discard",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `discard(label: string) -> unit`",
        "| label |",
        "| ----- |",
        '| "ok"  |',
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/discard.js`,
      "/** @param {string} label @returns {void} */\nexport function discard(label) { return; }\n",
    );
    const unitReport = await verify([unitSpec]);
    equal(unitReport.passed, true);
    equal(unitReport.summary.examples_checked, 1);

    const fsmSpec = `${dir}/order.js.v.md`;
    await Deno.writeTextFile(
      fsmSpec,
      [
        "# order",
        "## Permissions",
        "- Only: `pure`",
        "## State Machine",
        "- Verify: `step`",
        "- Terminal check: `isTerminal`",
        "- Rejected: `Rejected`",
        "```mermaid",
        "stateDiagram-v2",
        "  [*] --> Open",
        "  Open --> Closed : Close",
        "  Closed --> [*]",
        "```",
        "## Behavior",
        "### `step(state: State, event: Event) -> Decision`",
        "### `isTerminal(state: State) -> bool`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/order.js`,
      [
        '/** @typedef {"Open" | "Closed"} State */',
        '/** @typedef {"Close"} Event */',
        '/** @typedef {State | "Rejected"} Decision */',
        "/** @param {State} state @param {Event} event @returns {Decision} */",
        "export function step(state, event) {",
        '  if (state === "Open" && event === "Close") return "Closed";',
        '  return "Rejected";',
        "}",
        "/** @param {State} state @returns {boolean} */",
        "export function isTerminal(state) {",
        '  if (state === "Closed") return true;',
        "  return false;",
        "}",
      ].join("\n"),
    );
    const fsmReport = await verify([fsmSpec]);
    equal(fsmReport.passed, true);
    equal(fsmReport.summary.state_machines_verified, 1);
  });
});

Deno.test("checked JavaScript supports bytes, i32, readonly records, and Option<Record>", async () => {
  await withTemp(async (dir) => {
    const bytesSpec = `${dir}/first.js.v.md`;
    await Deno.writeTextFile(
      bytesSpec,
      [
        "# first",
        "## Permissions",
        "- Only: `pure`",
        "## Limits",
        "- Overflow: checked",
        "## Behavior",
        "### `firstByte(data: bytes) -> i32`",
        "- Given `len(data) > 0`",
        "- Returns `result == load_u8(data, 0)`",
        "| data | returns |",
        "| ---- | ------- |",
        '| b"A" | 65      |',
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/first.js`,
      [
        "/** @typedef {bigint} i32 */",
        "/** @param {Uint8Array} data @returns {i32} */",
        "export function firstByte(data) {",
        "  return BigInt(data[0]);",
        "}",
      ].join("\n"),
    );
    const bytesReport = await verify([bytesSpec]);
    equal(bytesReport.passed, true);
    equal(bytesReport.summary.examples_checked, 1);

    const optSpec = `${dir}/counter.js.v.md`;
    await Deno.writeTextFile(
      optSpec,
      [
        "# counter",
        "## Permissions",
        "- Only: `alloc`",
        "## Limits",
        "- Overflow: checked",
        "## Invariants",
        "- `Counter`: `count >= 1`",
        "## Behavior",
        "### `tryCounter(count: i64) -> Option<Counter>`",
        "- When `count < 1`, returns `result is None`",
        "- When `count >= 1`, returns `result is Some and unwrap(result).count == count`",
        "| count | returns |",
        "| ----- | ------- |",
        "| 0 | None |",
        "| 5 | Some(Counter { count: 5 }) |",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/counter.js`,
      [
        "/** @typedef {{ readonly count: bigint }} Counter */",
        "/** @param {bigint} count @returns {Counter | null} */",
        "export function tryCounter(count) {",
        "  if (count < 1n) return null;",
        "  return { count };",
        "}",
      ].join("\n"),
    );
    const optReport = await verify([optSpec]);
    equal(optReport.passed, true);
    equal(optReport.summary.examples_checked, 2);

    await Deno.writeTextFile(
      `${dir}/counter.js`,
      [
        "/** @typedef {{ readonly count: bigint }} Counter */",
        "/** @param {bigint} count @returns {Counter | null} */",
        "export function tryCounter(count) {",
        "  if (count < 1n) return null;",
        "  return { count: 0n };",
        "}",
      ].join("\n"),
    );
    const brokenInv = await verify([optSpec]);
    equal(brokenInv.stage, "proof");
  });
});

Deno.test("checked JavaScript supports scenarios, simulations, and native test suites", async () => {
  await withTemp(async (dir) => {
    const storeSpec = `${dir}/store.js.v.md`;
    await Deno.writeTextFile(
      storeSpec,
      [
        "# store",
        "## Permissions",
        "- Only: `db, io`",
        "## Behavior",
        "### `mark(id: string, host: Host) -> string`",
        "#### Scenario: persist key in checked JavaScript",
        '- Given `db["k"] is absent`',
        '- When `mark("k")`',
        '- Then `returns == "new"`',
        '- Then `stdout == "k"`',
        '- Then `db["k"] == "saved"`',
        "#### Simulate (2 seeds, seed_start: 5)",
        '- Given `db["k"] = "saved"`',
        '- `mark("k") == "saved"`',
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/store.js`,
      [
        "/** @typedef {{ dbGet(key: string): string | null, dbSet(key: string, value: string): void, write(text: string): void }} Host */",
        "/** @param {string} id @param {Host} host @returns {string} */",
        "export function mark(id, host) {",
        "  const existing = host.dbGet(id);",
        "  if (existing !== null) return existing;",
        '  host.dbSet(id, "saved");',
        "  host.write(id);",
        '  return "new";',
        "}",
      ].join("\n"),
    );
    const effectReport = await verify([storeSpec]);
    equal(effectReport.passed, true);
    equal(effectReport.extensions.scenarios_checked, 1);
    equal(effectReport.summary.simulations_run, 2);

    const testSpec = `${dir}/smoke.js.v.md`;
    await Deno.writeTextFile(
      testSpec,
      [
        "# smoke",
        "## Permissions",
        "- Only: `pure`",
        "## Tests",
        "### `checksTrue() -> bool`",
        "### `checksVoid() -> unit`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/smoke.js`,
      [
        "/** @returns {boolean} */",
        "function checksTrue() { return true; }",
        "/** @returns {void} */",
        "function checksVoid() { return; }",
      ].join("\n"),
    );
    const suiteReport = await verify([testSpec]);
    equal(suiteReport.passed, true);
    equal(suiteReport.extensions.native_tests_checked, 2);
  });
});

Deno.test("Core section 12 gate ordering applies consistently across pipelines", async () => {
  await withTemp(async (dir) => {
    const effectSpec = `${dir}/effect.ts.v.md`;
    const effectSource = `${dir}/effect.ts`;
    await Deno.writeTextFile(
      effectSpec,
      [
        "# effect",
        "## Permissions",
        "- Only: `db`",
        "## Behavior",
        "### `read(id: string, host: Host) -> string`",
        "#### Scenario: read",
        '- Given `db["a"] = "ok"`',
        '- When `read("a")`',
        '- Then `returns == "ok"`',
      ].join("\n"),
    );
    // Signature mismatch must report "export", not "check".
    await Deno.writeTextFile(
      effectSource,
      [
        "type Host = { dbGet(key: string): string | null };",
        "export function wrong(id: string, host: Host): string {",
        '  const v = host.dbGet(id); if (v !== null) return v; return "";',
        "}",
      ].join("\n"),
    );
    equal((await verify([effectSpec])).stage, "export");

    // Unlisted export must report "export".
    await Deno.writeTextFile(
      effectSource,
      [
        "type Host = { dbGet(key: string): string | null };",
        "export function read(id: string, host: Host): string {",
        '  const v = host.dbGet(id); if (v !== null) return v; return "";',
        "}",
        "export function extra(): boolean { return false; }",
      ].join("\n"),
    );
    equal((await verify([effectSpec])).stage, "export");

    // Type error must report "check" before "capabilities" and "export".
    await Deno.writeTextFile(
      effectSource,
      [
        "type Host = { dbGet(key: string): string | null; write(text: string): void };",
        "export function wrong(id: string, host: Host): string {",
        "  host.write(id);",
        "  return 123;",
        "}",
      ].join("\n"),
    );
    equal((await verify([effectSpec])).stage, "check");

    // Missing foreign import on effect module stops at "dependencies" before "capabilities".
    await Deno.writeTextFile(
      effectSpec,
      [
        "# effect",
        "## Permissions",
        "- Only: `db`",
        "## Imports",
        "- `missing.cs.v.md` (allow: `pure`)",
        "## Behavior",
        "### `read(id: string, host: Host) -> string`",
        "#### Scenario: read",
        '- Given `db["a"] = "ok"`',
        '- When `read("a")`',
        '- Then `returns == "ok"`',
      ].join("\n"),
    );
    equal((await verify([effectSpec])).stage, "dependencies");

    // Pure module with missing alloc AND extra export stops at "capabilities" before "export".
    const pureSpec = `${dir}/pure.ts.v.md`;
    await Deno.writeTextFile(
      pureSpec,
      [
        "# pure",
        "## Permissions",
        "- Only: `pure`",
        "## Behavior",
        "### `make() -> Outcome`",
        '- Returns `result.kind == "ok"`',
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/pure.ts`,
      [
        'type Outcome = { kind: "ok" };',
        'export function make(): Outcome { return { kind: "ok" }; }',
        "export function extra(): boolean { return false; }",
      ].join("\n"),
    );
    equal((await verify([pureSpec])).stage, "capabilities");
  });
});
