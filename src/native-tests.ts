import type { CoreDocument } from "./core/document.ts";
import type { Unit } from "./graph.ts";
import { type Spec, VerificationError } from "./model.ts";
import { effectivePermissions } from "./permissions.ts";
import type { SourceLine } from "./spec-blocks.ts";
import { parseFailureExpectation } from "./spec.ts";
import { modulePaths } from "./workspace.ts";
import { inherited } from "./workspace-spec.ts";

const dispatcher = "portafilterNativeTest";
const resultType = "PortafilterNativeTestResult";

export interface NativeSuite {
  spec: Spec;
  source: string;
  tests: { name: string; returns: string }[];
}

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

/** Add a private-snapshot dispatcher while preserving the production module's exports. */
export async function nativeSuite(
  path: string,
  markdown: string,
  core: CoreDocument,
): Promise<NativeSuite> {
  const { artifact } = modulePaths(path);
  const js = artifact.endsWith(".js");
  const parts = sections(markdown);
  for (const section of parts.keys()) {
    if (
      section !== "Tests" && section !== "Permissions" &&
      section !== "Expect Failure"
    ) {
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
  const ceiling = await inherited(path);
  const permissions = effectivePermissions(
    parts.get("Permissions")?.slice(1) ?? [],
    ceiling.permissions,
  );
  const spec: Spec = {
    signature: {
      name: dispatcher,
      parameters: [{ name: "test", type: "string" }],
      returns: resultType,
    },
    permissions,
    overflow: ceiling.overflow ?? "unbounded",
    expectFailure: expectHeading
      ? parseFailureExpectation(expectLines, expectHeading)
      : undefined,
    given: [],
    contracts: [],
    examples: core.functions.map(({ name, returns }) => ({
      args: [name],
      line: 1,
      expected: returns === "bool" ? true : null,
    })),
    cases: [],
    scenarios: [],
    simulations: [],
    fuzz: [],
  };
  const source = await Deno.readTextFile(artifact);
  const cases = core.functions.map(({ name }) =>
    `  if (test === ${JSON.stringify(name)}) return ${name}();`
  );
  const dispatch = [
    source,
    ...(js
      ? [
        `/** @typedef {boolean | void} ${resultType} */`,
        `/** @param {string} test @returns {${resultType}} */`,
        `export function ${dispatcher}(test) {`,
      ]
      : [
        `type ${resultType} = boolean | void;`,
        `export function ${dispatcher}(test: string): ${resultType} {`,
      ]),
    ...cases,
    "  return false;",
    "}",
  ].join("\n");

  return { spec, source: dispatch, tests: core.functions };
}

export function validateNativeSuite(unit: Unit, suite: NativeSuite): void {
  for (const test of suite.tests) {
    const helper = unit.module.helpers.find((candidate) =>
      candidate.signature.name === test.name
    );
    const expected = test.returns === "bool" ? "boolean" : "void";
    if (
      helper?.signature.returns !== expected ||
      helper.signature.parameters.length
    ) {
      throw new VerificationError(
        "check",
        `Native test ${test.name} must be a private zero-argument ${expected} function.`,
      );
    }
  }
}
