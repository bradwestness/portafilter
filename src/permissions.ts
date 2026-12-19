import { type Capability, VerificationError } from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";

import { capabilities } from "./core/syntax.ts";

export interface PermissionPolicy {
  mode: "only" | "allow" | "deny" | "unspecified";
  capabilities: Capability[];
  denied: Capability[];
}

export function effectivePermissionPolicy(
  directives: SourceLine[],
  ceiling?: PermissionPolicy,
): PermissionPolicy {
  let allowed = new Set<Capability>(ceiling?.capabilities);
  const denied = new Set<Capability>(ceiling?.denied);
  let mode: PermissionPolicy["mode"] = ceiling?.mode ?? "unspecified";
  for (const line of directives) {
    const [, directive, raw] =
      /^- (Only|Allow|Deny):\s*(.+)$/.exec(line.text) ?? [];
    if (!raw) {
      throw new VerificationError(
        "parse",
        "Expected an Only, Allow, or Deny permission directive.",
        line.line,
      );
    }
    const permissions = capabilities(raw, line);
    if (directive === "Only") {
      allowed = new Set(permissions);
      mode = "only";
    } else if (directive === "Allow") {
      for (const permission of permissions) allowed.add(permission);
      if (mode !== "only") mode = "allow";
    } else {
      for (const permission of permissions) denied.add(permission);
      if (mode === "unspecified") mode = "deny";
    }
  }
  const effective = [...allowed].filter((capability) =>
    !denied.has(capability)
  );
  if (
    ceiling &&
    effective.some((capability) => !ceiling.capabilities.includes(capability))
  ) {
    throw new VerificationError(
      "parse",
      "Permissions exceed the inherited directory ceiling.",
    );
  }
  return {
    mode,
    capabilities: effective.sort(),
    denied: [...denied].sort(),
  };
}

export function effectivePermissions(
  directives: SourceLine[],
  ceiling?: readonly Capability[],
): Capability[] {
  return effectivePermissionPolicy(
    directives,
    ceiling
      ? { mode: "only", capabilities: [...ceiling], denied: [] }
      : undefined,
  ).capabilities;
}
