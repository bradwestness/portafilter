type Expression = Deno.lint.Expression;

const errorConstructors = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "ReferenceError",
  "DOMException",
]);

function isErrorNew(
  node: Expression,
  hasName: (name: string) => boolean,
  isScalar: (expr: Expression) => boolean,
): boolean {
  if (
    node.type !== "NewExpression" || node.callee.type !== "Identifier" ||
    hasName(node.callee.name) || node.typeArguments ||
    !errorConstructors.has(node.callee.name)
  ) return false;
  const maxArgs = node.callee.name === "DOMException" ? 2 : 1;
  return node.arguments.length >= 1 && node.arguments.length <= maxArgs &&
    node.arguments.every((arg) =>
      arg.type !== "SpreadElement" && isScalar(arg)
    );
}

function isAssignedError(
  node: Expression,
  hasName: (name: string) => boolean,
  isScalar: (expr: Expression) => boolean,
): boolean {
  if (
    node.type !== "CallExpression" || node.optional || node.typeArguments ||
    node.arguments.length !== 2
  ) return false;
  const callee = node.callee;
  if (
    callee.type !== "MemberExpression" || callee.computed || callee.optional ||
    callee.object.type !== "Identifier" || callee.object.name !== "Object" ||
    hasName("Object") || callee.property.type !== "Identifier" ||
    callee.property.name !== "assign"
  ) return false;
  const [target, props] = node.arguments;
  if (
    !target || target.type === "SpreadElement" ||
    !isErrorNew(target, hasName, isScalar) ||
    !props || props.type !== "ObjectExpression"
  ) return false;
  return props.properties.every((prop) =>
    prop.type === "Property" && !prop.computed && !prop.method &&
    prop.kind === "init" && prop.key.type === "Identifier" &&
    (prop.key.name === "code" || prop.key.name === "name") &&
    isScalar(prop.value as Expression)
  );
}

export function isModeledThrow(
  node: Expression,
  hasName: (name: string) => boolean,
  isScalar: (expr: Expression) => boolean,
): boolean {
  return isErrorNew(node, hasName, isScalar) ||
    isAssignedError(node, hasName, isScalar);
}
