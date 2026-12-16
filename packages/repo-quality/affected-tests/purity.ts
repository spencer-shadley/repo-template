/** Conservative proof that evaluating a module only defines bindings. */
import ts from "typescript";

const arithmeticOperators = new Set([
  ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.AsteriskAsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken,
]);

function unmodifiedClass(member: ts.ClassElement): boolean {
  if (ts.isComputedPropertyName(member.name ?? member) || (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)) return false;
  if (ts.isClassStaticBlockDeclaration(member)) return false;
  const isStatic = ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((part) => part.kind === ts.SyntaxKind.StaticKeyword);
  return !isStatic || !ts.isPropertyDeclaration(member) || member.initializer === undefined || inertInitializer(member.initializer);
}

function inertClass(node: ts.ClassLikeDeclaration): boolean {
  return !node.heritageClauses?.some((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
    && !ts.getDecorators(node)?.length && node.members.every(unmodifiedClass);
}

function validRegularExpression(literal: ts.RegularExpressionLiteral): boolean {
  const delimiter = literal.text.lastIndexOf("/");
  try {
    new RegExp(literal.text.slice(1, delimiter), literal.text.slice(delimiter + 1));
    return true;
  } catch {
    return false;
  }
}

function isPrimitiveLiteral(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)
    || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword;
}

/** Numeric arithmetic cannot invoke user code or produce BigInt arithmetic errors. */
function isNumericArithmetic(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return isNumericArithmetic(node.expression);
  return ts.isBinaryExpression(node) && arithmeticOperators.has(node.operatorToken.kind)
    && isNumericArithmetic(node.left) && isNumericArithmetic(node.right);
}

function inertInitializer(node: ts.Expression): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || isPrimitiveLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    return inertInitializer(node.expression);
  }
  if (ts.isRegularExpressionLiteral(node)) return validRegularExpression(node);
  if (ts.isTemplateExpression(node)) return node.templateSpans.every((span) => ts.isStringLiteralLike(span.expression));
  if (ts.isBinaryExpression(node)) return isNumericArithmetic(node);
  return ts.isClassExpression(node) && inertClass(node);
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

function inertStatement(node: ts.Statement): boolean {
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword)) return true;
  if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
      || ts.isExportDeclaration(node) || ts.isEmptyStatement(node)) return true;
  if (ts.isImportDeclaration(node)) return node.importClause !== undefined;
  if (ts.isExpressionStatement(node)) return ts.isStringLiteral(node.expression);
  if (ts.isClassDeclaration(node)) return inertClass(node);
  if (ts.isExportAssignment(node)) return !node.isExportEquals && inertInitializer(node.expression);
  if (!ts.isVariableStatement(node) || (node.declarationList.flags & ts.NodeFlags.Using) !== 0) return false;
  return node.declarationList.declarations.every((binding) => ts.isIdentifier(binding.name)
    && (binding.initializer === undefined || inertInitializer(binding.initializer)));
}

function parseSource(source: string, fileName: string): ts.SourceFile | undefined {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest);
  return "parseDiagnostics" in file && Array.isArray(file.parseDiagnostics) && file.parseDiagnostics.length === 0 ? file : undefined;
}

/** Checks for possible evaluation effects. Link stability is checked separately. */
export function topLevelSideEffectFree(source: string, fileName = "module.ts"): boolean {
  return parseSource(source, fileName)?.statements.every(inertStatement) === true;
}

function declaredExports(node: ts.Statement): readonly string[] | undefined {
  if (ts.isExportAssignment(node) || hasModifier(node, ts.SyntaxKind.DefaultKeyword)) return ["default"];
  if (!hasModifier(node, ts.SyntaxKind.ExportKeyword) || hasModifier(node, ts.SyntaxKind.DeclareKeyword)) return [];
  if (ts.isFunctionDeclaration(node) && node.body !== undefined && node.name) return [node.name.text];
  if (ts.isClassDeclaration(node) && node.name) return [node.name.text];
  if (!ts.isVariableStatement(node)) return [];
  const declarations = node.declarationList.declarations.map((declaration) => declaration.name);
  return declarations.every(ts.isIdentifier) ? declarations.map((name) => name.text) : undefined;
}

/** Links and export names that must remain stable to prune importers of unrelated names. */
export function moduleLinkSignature(source: string, fileName: string): string | undefined {
  const file = parseSource(source, fileName);
  if (file === undefined) return undefined;
  const links: string[] = [];
  const names: string[] = [];
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      // Local export lists need a separate proof that each local binding still exists at runtime.
      if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier === undefined) return undefined;
      links.push(node.getText(file));
      continue;
    }
    const declared = declaredExports(node);
    if (declared === undefined) return undefined;
    names.push(...declared);
  }
  return JSON.stringify([links, names.toSorted((left, right) => left.localeCompare(right))]);
}

/** Checks each reachable module's local evaluation once before pruning. */
export function loadsSideEffectFree(
  file: string, loads: ReadonlyMap<string, ReadonlySet<string>>, fileFree: (file: string) => boolean,
): boolean {
  const seen = new Set([file]);
  for (const next of seen) {
    if (!fileFree(next)) return false;
    for (const loaded of loads.get(next) ?? []) seen.add(loaded);
  }
  return true;
}
