import { sha256Digest } from "./blake3.ts";
import { parseCore } from "./core/document.ts";
import { parseLimits } from "./limits.ts";
import type { EffectivePolicy, VerificationEvidence } from "./model.ts";
import { effectivePermissionPolicy } from "./permissions.ts";
import { readMarkdown } from "./read-spec.ts";
import { inherited } from "./workspace-spec.ts";
import {
  modulePaths,
  regularPath,
  withinWorkspace,
  workspaceRoot,
} from "./workspace.ts";

function relativePath(file: string, root: string): string {
  if (file.startsWith(root)) {
    return file.slice(root.endsWith("/") ? root.length : root.length + 1);
  }
  return modulePaths(file).basename;
}

async function buildSubject(identity: string): Promise<
  {
    relative: string;
    digest: string;
    evidence: VerificationEvidence;
  } | undefined
> {
  try {
    const parent = modulePaths(identity).parent || ".";
    const root = await workspaceRoot(parent);
    const relative = identity.startsWith(root)
      ? identity.slice(root.endsWith("/") ? root.length : root.length + 1)
      : modulePaths(identity).basename + ".v.md";
    const specBytes = await Deno.readFile(identity);
    const specDigest = await sha256Digest(specBytes);
    const markdown = await readMarkdown(identity);
    const core = parseCore(markdown);
    const ceiling = await inherited(identity);
    const permBlock = core.blocks.find(({ kind }) => kind === "Permissions");
    const limitBlock = core.blocks.find(({ kind }) => kind === "Limits");
    const policy = effectivePermissionPolicy(
      permBlock?.content ?? [],
      ceiling.permissionPolicy,
    );
    const limits = parseLimits(limitBlock?.content ?? [], {
      overflow: ceiling.overflow,
      budget: ceiling.budget,
    });
    const effectiveCapabilities = policy.capabilities.length
      ? policy.capabilities
      : policy.mode === "only"
      ? ["pure"]
      : [];
    const effectivePolicy: EffectivePolicy = {
      permissions: {
        mode: policy.mode,
        capabilities: effectiveCapabilities,
        ...(policy.denied.length ? { denied: policy.denied } : {}),
      },
      overflow: limits.overflow,
      ...(limits.budget
        ? { limits: { [limits.budget.kind]: `<= ${limits.budget.max}` } }
        : {}),
    };
    const checkedEntries: [string, string][] = [];
    const artifact = modulePaths(identity).artifact;
    if (await regularPath(artifact)) {
      checkedEntries.push([
        relativePath(artifact, root),
        await sha256Digest(await Deno.readFile(artifact)),
      ]);
    }
    for (const manifest of ceiling.manifests) {
      if (withinWorkspace(manifest, root) && await regularPath(manifest)) {
        checkedEntries.push([
          relativePath(manifest, root),
          await sha256Digest(await Deno.readFile(manifest)),
        ]);
      }
    }
    checkedEntries.sort(([a], [b]) => a.localeCompare(b));
    const isTestSuite = core.sections.includes("Tests");
    return {
      relative,
      digest: specDigest,
      evidence: {
        spec: relative,
        spec_digest: specDigest,
        core: "verifiedmark-core/0.3",
        profile: "verifiedmark-ts/0.2",
        effective_policy: effectivePolicy,
        checked_inputs: Object.fromEntries(checkedEntries),
        eligible: !isTestSuite,
      },
    };
  } catch {
    return undefined;
  }
}

export async function collectDigestsAndEvidence(
  identities: ReadonlySet<string>,
): Promise<{
  digests?: Record<string, string>;
  evidence?: VerificationEvidence[];
}> {
  if (!identities.size) return {};
  const subjects: NonNullable<Awaited<ReturnType<typeof buildSubject>>>[] = [];
  for (const identity of [...identities].sort()) {
    const subject = await buildSubject(identity);
    if (subject) subjects.push(subject);
  }
  if (!subjects.length) return {};
  subjects.sort((a, b) => a.relative.localeCompare(b.relative));
  return {
    digests: Object.fromEntries(
      subjects.map((subject) => [subject.relative, subject.digest]),
    ),
    evidence: subjects.map((subject) => subject.evidence),
  };
}
