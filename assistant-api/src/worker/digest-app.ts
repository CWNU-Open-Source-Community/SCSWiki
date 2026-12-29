import ts from 'typescript';
import type { DigestAppRelease } from '../db/schema/broadcasts';

function unwrap(value: ts.Expression): ts.Expression {
  while (
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isParenthesizedExpression(value)
  )
    value = value.expression;
  return value;
}

// Read only the literal manifest. Never import or evaluate code from the content repository.
function readManifest(source: string): DigestAppRelease | undefined {
  const file = ts.createSourceFile('mobile-app-release.ts', source, ts.ScriptTarget.Latest);
  const declaration = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find(({ name }) => ts.isIdentifier(name) && name.text === 'MOBILE_APP_RELEASE_MANIFEST');
  if (!declaration?.initializer) return;
  const manifest = unwrap(declaration.initializer);
  if (!ts.isObjectLiteralExpression(manifest)) return;
  const fields = new Map<string, ts.Expression>();
  for (const prop of manifest.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    )
      return;
    fields.set(prop.name.text, unwrap(prop.initializer));
  }
  const version = fields.get('version');
  const build = fields.get('buildNumber');
  const releaseNotes = fields.get('releaseNotes');
  if (!version || !ts.isStringLiteralLike(version) || !version.text.trim()) return;
  if (!build || !ts.isNumericLiteral(build) || !Number.isSafeInteger(Number(build.text))) return;
  if (!releaseNotes || !ts.isArrayLiteralExpression(releaseNotes)) return;
  // PostgreSQL JSONB cannot store NUL or unpaired surrogates decoded from TS escapes.
  if (/[\0\p{Cs}]/u.test(version.text)) return;
  const notes: string[] = [];
  for (const note of releaseNotes.elements) {
    if (!ts.isStringLiteralLike(note)) return;
    notes.push(note.text.replace(/[\0\p{Cs}]/gu, ' '));
  }
  return { version: version.text, buildNumber: Number(build.text), notes };
}

export function appReleaseUpdate(previous: string | undefined, current: string) {
  const head = readManifest(current);
  if (!head || previous === undefined) return head;
  const base = readManifest(previous);
  if (
    base &&
    (head.buildNumber > base.buildNumber ||
      (head.buildNumber === base.buildNumber && head.version !== base.version))
  )
    return head;
}
