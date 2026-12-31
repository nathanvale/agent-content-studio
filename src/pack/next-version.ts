import { parsePackReference } from "./rules.ts";
import type { PackReference } from "./rules.ts";

type PackIdentity = { readonly name: string; readonly version: number };

export function packIdentityOf(reference: PackReference): PackIdentity {
  const at = reference.lastIndexOf("@");
  return {
    name: reference.slice(0, at),
    version: Number(reference.slice(at + 1)),
  };
}

export function versionsOf(
  name: string,
  references: Iterable<PackReference>,
): readonly PackReference[] {
  return [...references]
    .filter((reference) => packIdentityOf(reference).name === name)
    .toSorted((a, b) => packIdentityOf(b).version - packIdentityOf(a).version);
}

export function activeReferencesOf(
  references: readonly PackReference[],
): readonly PackReference[] {
  const names = new Set(references.map((each) => packIdentityOf(each).name));
  return [...names].flatMap((name) => versionsOf(name, references).slice(0, 1));
}

export function freeReferenceFor(
  name: string,
  fileNames: readonly string[],
  others: Iterable<PackReference>,
): PackReference | undefined {
  const opening = `${name}@`;
  const inFiles = fileNames.flatMap((fileName) => {
    const plain = fileName.toLowerCase().replace(/^\.+/, "");
    const digits = plain.startsWith(opening)
      ? /^\d+/.exec(plain.slice(opening.length))
      : null;
    return digits === null ? [] : [Number(digits[0])];
  });
  const inOthers = versionsOf(name, others).map(
    (reference) => packIdentityOf(reference).version,
  );
  const highest = Math.max(0, ...inFiles, ...inOthers);
  return parsePackReference(`${name}@${String(highest + 1)}`);
}

export function jsonTextWith(
  raw: unknown,
  changes: Readonly<Record<string, unknown>>,
  byteLimit: number,
): string {
  const fields = typeof raw === "object" && raw !== null ? raw : {};
  const next = { ...fields, ...changes };
  const spaced = `${JSON.stringify(next, null, 2)}\n`;
  return new TextEncoder().encode(spaced).length > byteLimit
    ? JSON.stringify(next)
    : spaced;
}
