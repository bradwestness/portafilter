import { matchesDigest } from "./blake3.ts";
import { importRule } from "./core/syntax.ts";
import { parseCore } from "./core/document.ts";
import { enforceOverflowCeiling, overflowMode } from "./limits.ts";
import {
  type Capability,
  type OverflowMode,
  type SpecImport,
  VerificationError,
} from "./model.ts";
import { effectivePermissions } from "./permissions.ts";
import type { TopologyUnit } from "./topology.ts";
import { modulePaths, regularPath, resolveWorkspacePath } from "./workspace.ts";

export interface ForeignAttestation {
  /** Path to the foreign spec, resolved from the caller's working directory. */
  spec: string;
  /** Only supply reports obtained from a trusted foreign verifier or orchestrator. */
  report: unknown;
}

const profiles: Readonly<Record<string, string>> = {
  rs: "verifiedmark-rust/0.2",
  cs: "verifiedmark-dotnet/0.2",
  wasm: "verifiedmark-wasm/0.2",
  trn: "verifiedmark-wasm/0.2",
  py: "verifiedmark-python/0.1",
  go: "verifiedmark-go/0.1",
};

const portable = new Set([
  "bool",
  "i32",
  "i64",
  "int",
  "f64",
  "bytes",
  "string",
  "unit",
]);

interface ReceiptContext {
  root: string;
  reports: ReadonlyMap<string, unknown>;
  active: Set<string>;
}

export interface VerifiedForeign extends TopologyUnit {
  permissions: Capability[];
  profile: string;
  relative: string;
  markdown: string;
  explicitOverflow: boolean;
  artifactDigests: Readonly<Record<string, unknown>>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function readAttestations(value: unknown): ForeignAttestation[] {
  if (!Array.isArray(value)) {
    throw new VerificationError(
      "dependencies",
      "Expected an array of trusted foreign attestations.",
    );
  }
  return value.map((entry: unknown) => {
    const item = record(entry);
    if (
      typeof item?.spec !== "string" || !item.spec ||
      !Object.hasOwn(item, "report")
    ) {
      throw new VerificationError(
        "dependencies",
        "A trusted foreign attestation needs a spec path and a report.",
      );
    }
    return { spec: item.spec, report: item.report };
  });
}

export async function indexAttestations(
  attestations: readonly ForeignAttestation[],
): Promise<Map<string, unknown>> {
  const reports = new Map<string, unknown>();
  for (const entry of attestations) {
    const path = await Deno.realPath(entry.spec).catch(() => entry.spec);
    if (reports.has(path)) {
      throw new VerificationError(
        "dependencies",
        `Duplicate trusted attestation for ${path}.`,
      );
    }
    reports.set(path, entry.report);
  }
  return reports;
}

function expectedProfile(path: string): string {
  const extension = /\.([a-z]+)\.v\.md$/.exec(path)?.[1] ?? "";
  const profile = Object.hasOwn(profiles, extension)
    ? profiles[extension]
    : undefined;
  if (!profile) {
    throw new VerificationError(
      "dependencies",
      `No supported VerifiedMark profile for ${path}.`,
    );
  }
  return profile;
}

function passing(value: unknown): boolean {
  const report = record(value);
  return report?.schema_version === "verifiedmark-report/0.2" &&
    report.passed === true && report.stage === "ok" &&
    (report.tool === undefined ||
      typeof record(report.tool)?.name === "string" &&
        typeof record(report.tool)?.version === "string") &&
    Array.isArray(report.diagnostics) &&
    report.diagnostics.every((item: unknown) => {
      const level = record(item)?.severity;
      return level === "warning" || level === "info";
    }) &&
    (report.reports === undefined ||
      (Array.isArray(report.reports) && report.reports.every(passing)));
}

async function verifyReceipt(
  receipt: unknown,
  relative: string,
  profile: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Readonly<Record<string, unknown>>> {
  const report = record(receipt);
  if (!passing(report)) {
    throw new VerificationError(
      "dependencies",
      `Missing or failing trusted verification report for ${relative}.`,
    );
  }
  // An aggregate receipt must name the matching producer's passing child.
  const candidates = Array.isArray(report?.reports) ? report.reports : [report];
  const owners = candidates.map(record).filter((entry) =>
    entry?.profile === profile
  );
  const digest = record(owners[0]?.digests)?.[relative];
  if (
    owners.length !== 1 || !await matchesDigest(bytes, digest) ||
    record(owners[0]?.extensions)?.core_conformance === "partial"
  ) {
    throw new VerificationError(
      "dependencies",
      `Trusted report digest or profile does not match ${relative}.`,
    );
  }
  return record(record(owners[0]?.extensions)?.artifact_digests) ?? {};
}

async function bytesOf(path: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!await regularPath(path)) {
    throw new VerificationError(
      "dependencies",
      `Expected a regular foreign specification at ${path}.`,
    );
  }
  return await Deno.readFile(path);
}

function parseForeign(bytes: Uint8Array): ReturnType<typeof parseCore> {
  try {
    return parseCore(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new VerificationError(
      "dependencies",
      `Invalid foreign specification. ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function verifyForeignDependency(
  path: string,
  entry: SpecImport,
  ceiling: readonly Capability[],
  limits: OverflowMode,
  context: ReceiptContext,
): Promise<VerifiedForeign> {
  if (context.active.has(path)) {
    throw new VerificationError(
      "dependencies",
      `Cyclic foreign import at ${path}.`,
      entry.line,
    );
  }
  const receipt = context.reports.get(path);
  if (!receipt) {
    throw new VerificationError(
      "dependencies",
      `Foreign profile import requires a supported verified ABI: ${entry.path}.`,
      entry.line,
    );
  }
  const bytes = await bytesOf(path);
  const relative = path.slice(
    context.root.endsWith("/") ? context.root.length : context.root.length + 1,
  );
  const profile = expectedProfile(path);
  const artifactDigests = await verifyReceipt(
    receipt,
    relative,
    profile,
    bytes,
  );
  const spec = parseForeign(bytes);
  if (
    !spec.sections.includes("Behavior") || !spec.functions.length ||
    spec.functions.some((fn) =>
      ![fn.returns, ...fn.parameterTypes].every((type) => portable.has(type))
    )
  ) {
    throw new VerificationError(
      "dependencies",
      `Foreign specification ${relative} requires a portable Behavior signature.`,
    );
  }

  const declared = spec.blocks.find(({ kind }) => kind === "Permissions");
  if (!declared?.content.some(({ text }) => text.startsWith("- Only: "))) {
    throw new VerificationError(
      "dependencies",
      `Foreign specification ${relative} requires an explicit Only capability ceiling.`,
    );
  }
  const capabilities = effectivePermissions(declared.content);
  if (
    capabilities.some((capability) =>
      !ceiling.includes(capability) ||
      entry.allow && !entry.allow.includes(capability)
    )
  ) {
    throw new VerificationError(
      "dependencies",
      `Foreign import ${relative} widens permissions.`,
    );
  }
  const overflow = spec.blocks.find(({ kind }) => kind === "Limits")
    ?.content.find(({ text }) => text.startsWith("- Overflow: "))?.text;
  const mode = overflowMode(overflow);
  enforceOverflowCeiling(mode, limits, "dependencies");
  const dependencies = await verifyTransitive(
    path,
    spec,
    capabilities,
    mode,
    context,
  );
  return {
    path,
    basename: modulePaths(path).basename,
    dependencies,
    permissions: capabilities,
    profile,
    relative,
    artifactDigests,
    explicitOverflow: overflow !== undefined,
    markdown: new TextDecoder().decode(bytes),
  };
}

async function verifyTransitive(
  path: string,
  spec: ReturnType<typeof parseCore>,
  capabilities: Capability[],
  mode: OverflowMode,
  context: ReceiptContext,
): Promise<TopologyUnit["dependencies"]> {
  context.active.add(path);
  const dependencies = new Map<
    string,
    { unit: TopologyUnit; permissions: Capability[] }
  >();
  try {
    const directory = path.slice(0, path.lastIndexOf("/")) || "/";
    const entries = spec.blocks.find(({ kind }) =>
      kind === "Imports"
    )?.content ?? [];
    for (const line of entries) {
      const edge = importRule(line);
      const unit = await verifyForeignDependency(
        resolveWorkspacePath(directory, edge.path, context.root),
        edge,
        capabilities,
        mode,
        context,
      );
      dependencies.set(unit.path, { unit, permissions: unit.permissions });
    }
    return dependencies;
  } finally {
    context.active.delete(path);
  }
}
