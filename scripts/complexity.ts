const limit = 20;
const functions =
  ":matches(FunctionDeclaration, FunctionExpression, ArrowFunctionExpression)";
const decisions =
  ":matches(IfStatement, ConditionalExpression, LogicalExpression, " +
  "ForStatement, ForInStatement, ForOfStatement, WhileStatement, DoWhileStatement, CatchClause, SwitchCase[test])";

const complexity: Deno.lint.Plugin = {
  name: "portafilter-ci",
  rules: {
    complexity: {
      create(context) {
        const active: number[] = [];
        return {
          [functions]() {
            active.push(1);
          },
          [decisions]() {
            const current = active.at(-1);
            if (current !== undefined) active[active.length - 1] = current + 1;
          },
          [functions + ":exit"](node) {
            const score = active.pop();
            if (score !== undefined && score > limit) {
              context.report({
                node,
                message: `Cyclomatic complexity ${score} exceeds ${limit}.`,
              });
            }
          },
        };
      },
    },
  },
};

export default complexity;
