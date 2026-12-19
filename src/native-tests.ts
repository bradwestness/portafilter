import { loadTestImplementation } from "./compiler.ts";
import type { CoreDocument } from "./core/document.ts";
import { importRule } from "./core/syntax.ts";
import { checkSnapshot, executeRunner, prepareRunner } from "./examples.ts";
import { declaredImports } from "./imports.ts";
import { overflowMode } from "./limits.ts";
import {
  type Diagnostic,
  type SpecDocument,
  VerificationError,
} from "./model.ts";
import { effectivePermissions } from "./permissions.ts";
import type { SourceLine } from "./spec-blocks.ts";
import { parseFailureExpectation } from "./spec.ts";
import { inherited } from "./workspace-spec.ts";
import {
  modulePaths,
  regularPath,
  resolveWorkspacePath,
  workspaceRoot,
} from "./workspace.ts";

const dispatcher = "portafilterNativeTest";

const allowedSections = new Set([
  "Tests",
  "Permissions",
  "Limits",
  "Imports",
  "Expect Failure",
]);

function sections(markdown: string): Map<string, SourceLine[]> {
  const parts = new Map<string, SourceLine[]>();
  let heading: string | undefined;
  for (const [index, raw] of markdown.split(/\r?\n/).entries()) {
    const text = raw.trim();
    if (text.startsWith("## ")) {
      heading = text.slice(3);
      parts.set(heading, [{ text, line: index + 1 }]);
    } else if (heading && text) {
      parts.get(heading)?.push({ text, line: index + 1 });
    }
  }
  return parts;
}

function relativeInRoot(file: string, root: string): string {
  return file.slice(root.endsWith("/") ? root.length : root.length + 1);
}

async function copyWorkspaceTree(
  temp: string,
  root: string,
  entry: string,
): Promise<{ snapshot: string; entryRel: string }> {
  const copied = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (!file || copied.has(file)) continue;
    if (!await regularPath(file)) {
      throw new VerificationError(
        "dependencies",
        `Expected a regular paired file at ${file}.`,
      );
    }
    copied.add(file);
    const rel = relativeInRoot(file, root);
    const dest = `${temp}/suite/${rel}`;
    const dir = dest.slice(0, dest.lastIndexOf("/"));
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(dest, await Deno.readTextFile(file));
    const info = await loadTestImplementation(temp, dest);
    const parentDir = file.slice(0, file.lastIndexOf("/")) || "/";
    for (const spec of info.imports) {
      queue.push(resolveWorkspacePath(parentDir, spec, root));
    }
  }
  const entryRel = relativeInRoot(entry, root);
  return { snapshot: `${temp}/suite/${entryRel}`, entryRel };
}

interface TestOutcome {
  ok: boolean;
  value?: unknown;
  error?: string;
}

function parseSuiteMeta(markdown: string, core: CoreDocument) {
  const parts = sections(markdown);
  for (const section of parts.keys()) {
    if (!allowedSections.has(section)) {
      throw new VerificationError(
        "parse",
        `Unsupported native test suite section ${section}.`,
      );
    }
  }
  if (
    core.functions.length === 0 ||
    parts.get("Tests")?.some(({ text }) =>
      /^(?:#### |- |\||\x60{3})/.test(text)
    )
  ) {
    throw new VerificationError(
      "parse",
      "Native test suites require signatures and ordinary prose.",
    );
  }
  if (core.functions.some(({ name }) => name === dispatcher)) {
    throw new VerificationError(
      "parse",
      "The native test dispatcher identifier is reserved.",
    );
  }
  const [expectHeading, ...expectLines] = parts.get("Expect Failure") ?? [];
  return {
    parts,
    expectFailure: expectHeading
      ? parseFailureExpectation(expectLines, expectHeading)
      : undefined,
  };
}

function buildDispatcher(
  source: string,
  js: boolean,
  tests: readonly { name: string; async: boolean }[],
): string {
  const entries = tests.map(({ name, async: isAsync }) =>
    `  { name: ${JSON.stringify(name)}, run: async () => ${
      isAsync ? `await ${name}()` : `${name}()`
    } }`
  );
  const signature = js
    ? `/** @returns {Promise<Array<{ ok: boolean, value?: unknown, error?: string }>>} */\nexport async function ${dispatcher}()`
    : `export async function ${dispatcher}(): Promise<{ ok: boolean; value?: unknown; error?: string }[]>`;
  return [
    source,
    `${signature} {`,
    `  const tests = [\n${entries.join(",\n")}\n  ];`,
    "  const results = [];",
    "  for (const test of tests) {",
    "    try {",
    "      const value = await test.run();",
    "      results.push({ ok: true, value: value === undefined ? null : value });",
    "    } catch (error) {",
    "      results.push({ ok: false, error: error instanceof Error ? error.message : String(error) });",
    "    }",
    "  }",
    "  return results;",
    "}",
  ].join("\n");
}

export async function runNativeSuite(
  temp: string,
  path: string,
  markdown: string,
  core: CoreDocument,
  reports: ReadonlyMap<string, unknown>,
): Promise<{ checked: number; failure?: Diagnostic }> {
  const { parts, expectFailure } = parseSuiteMeta(markdown, core);
  const ceiling = await inherited(path);
  const permissions = effectivePermissions(
    parts.get("Permissions")?.slice(1) ?? [],
    ceiling.permissions,
  );
  const overflow = overflowMode(
    parts.get("Limits")?.slice(1)[0]?.text,
    ceiling.overflow,
  );
  const { parent, basename } = modulePaths(path);
  const directory = await Deno.realPath(parent || ".");
  const root = await workspaceRoot(directory);
  const imports = (parts.get("Imports")?.slice(1) ?? []).map(importRule);
  if (imports.length) {
    const stubDoc: SpecDocument = {
      title: core.title,
      kind: "Tests",
      functions: [{
        signature: { name: dispatcher, parameters: [], returns: "void" },
        permissions,
        overflow,
        expectFailure,
        given: [],
        contracts: [],
        examples: [],
        cases: [],
        scenarios: [],
        simulations: [],
        fuzz: [],
      }],
      sequences: [],
      implements: [],
      imports,
      bindings: new Map(),
    };
    await declaredImports(stubDoc, directory, root, reports);
  }
  const resolved = `${directory}/${basename}`;
  const { snapshot, entryRel } = await copyWorkspaceTree(temp, root, resolved);
  const info = await loadTestImplementation(temp, snapshot);
  await checkSnapshot(temp, snapshot);

  const testFns = core.functions.map((test) => {
    const helper = info.helpers.find((item) => item.name === test.name);
    const syncReturn = test.returns === "bool" ? "boolean" : "void";
    const asyncReturn = `Promise<${syncReturn}>`;
    if (
      !helper || helper.params !== 0 ||
      helper.returns !== syncReturn && helper.returns !== asyncReturn
    ) {
      throw new VerificationError(
        "check",
        `Native test ${test.name} must be a private zero-argument ${syncReturn} function.`,
      );
    }
    return { ...test, async: helper.async || helper.returns === asyncReturn };
  });
  if (testFns.some((t) => t.async) && !permissions.includes("async")) {
    throw new VerificationError(
      "capabilities",
      "Async native tests require the async capability.",
    );
  }
  if (info.exports.length) {
    throw new VerificationError(
      "export",
      "Native test suites cannot export production functions.",
    );
  }
  const source = await Deno.readTextFile(snapshot);
  await Deno.writeTextFile(
    snapshot,
    buildDispatcher(source, basename.endsWith(".js"), testFns),
  );
  const runner = await prepareRunner(
    temp,
    "native-tests",
    [
      `import { ${dispatcher} } from ${JSON.stringify("./suite/" + entryRel)};`,
      `console.log(JSON.stringify(await ${dispatcher}()));`,
    ].join("\n"),
  );
  const outcomes = await executeRunner<TestOutcome[]>(temp, runner);
  for (const [index, test] of testFns.entries()) {
    const outcome = outcomes[index];
    const expected = test.returns === "bool" ? true : null;
    if (
      !outcome || !outcome.ok ||
      test.returns === "bool" && outcome.value !== true
    ) {
      return {
        checked: index,
        failure: {
          stage: "scenario",
          severity: "error",
          target: test.name,
          message: outcome?.error
            ? `Native test ${test.name} threw: ${outcome.error}`
            : `Native test ${test.name} returned ${
              JSON.stringify(outcome?.value)
            }.`,
          witness: {
            kind: "example",
            inputs: {},
            expected,
            actual: outcome?.ok
              ? (outcome.value as Diagnostic["witness"] extends
                { actual?: infer A } ? A : never)
              : outcome?.error,
          },
        },
      };
    }
  }
  return { checked: testFns.length };
}
