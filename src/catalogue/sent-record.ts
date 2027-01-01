import { join } from "node:path";
import { RunKey } from "../artifact/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import {
  createCatalogueBytes,
  jsonBytes,
  readCatalogueBytes,
  readCatalogueJson,
  textOf,
} from "./store.ts";

type SentRecord = {
  readonly run: RunKey;
  readonly number: number;
  readonly requestSha256: string;
  readonly studio: string;
};

type SentCatalogue = {
  readonly root: string;
  folderNames(folder: "sent"): Promise<
    | { readonly kind: "listed"; readonly names: readonly string[] }
    | {
        readonly kind: "unlisted";
        readonly folder: string;
        readonly code: string;
      }
  >;
};

type SentState =
  | { readonly kind: "not-sent"; readonly number: number }
  | { readonly kind: "sent"; readonly record: SentRecord }
  | { readonly kind: "unreadable"; readonly reason: string };

const sentFields = ["run", "number", "requestSha256", "studio"];
const notSentFields = ["run", "number", "causeCode"];
const notSentCauses = ["limit", "sign-in", "not-taken"] as const;
type NotSentCause = (typeof notSentCauses)[number];
const fileNamePattern =
  /^([a-z0-9][a-z0-9-]{2,63})\.([1-9][0-9]{0,8})(\.not-sent)?\.json$/;

export function notSentCauseOf(value: string): NotSentCause | undefined {
  return notSentCauses.find((cause) => cause === value);
}

function sentPath(root: string, run: RunKey, number: number): string {
  return join(root, "sent", `${run.text}.${String(number)}.json`);
}

function notSentPath(root: string, run: RunKey, number: number): string {
  return join(root, "sent", `${run.text}.${String(number)}.not-sent.json`);
}

export function hasSentRecord(
  root: string,
  run: RunKey,
  number: number,
): boolean {
  return readCatalogueBytes(root, sentPath(root, run, number)).kind === "read";
}

function parseSent(raw: unknown): SentRecord | undefined {
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const number = fieldOf(raw, "number");
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const studio = textOf(raw, "studio");
  return run.ok &&
    typeof number === "number" &&
    requestSha256 !== undefined &&
    studio !== undefined &&
    studio.trim() !== "" &&
    unknownFieldOf(raw, sentFields) === undefined
    ? { run: run.value, number, requestSha256, studio }
    : undefined;
}

function isNotSent(raw: unknown, run: RunKey, number: number): boolean {
  const causeCode = textOf(raw, "causeCode");
  return (
    textOf(raw, "run") === run.text &&
    fieldOf(raw, "number") === number &&
    causeCode !== undefined &&
    notSentCauseOf(causeCode) !== undefined &&
    unknownFieldOf(raw, notSentFields) === undefined
  );
}

function unreadable(reason: string): SentState {
  return {
    kind: "unreadable",
    reason: `${reason}. Nothing is sent while this cannot be read, because the request may already be with the Studio`,
  };
}

function numbersIn(
  names: readonly string[],
  run: RunKey,
): { readonly sent: Set<number>; readonly notSent: Set<number> } {
  const sent = new Set<number>();
  const notSent = new Set<number>();
  for (const name of names) {
    const match = fileNamePattern.exec(name);
    if (match?.[1] !== run.text) continue;
    (match[3] === undefined ? sent : notSent).add(Number(match[2]));
  }
  return { sent, notSent };
}

export async function sentStateOf(
  catalogue: SentCatalogue,
  run: RunKey,
): Promise<SentState> {
  const listed = await catalogue.folderNames("sent");
  if (listed.kind === "unlisted")
    return unreadable(`${listed.folder} cannot be listed (${listed.code})`);
  const { sent, notSent } = numbersIn(listed.names, run);
  const newest = Math.max(0, ...sent, ...notSent);
  for (let number = 1; number <= newest; number += 1) {
    const path = sentPath(catalogue.root, run, number);
    const read = readCatalogueJson(catalogue.root, path);
    if (read.kind === "missing")
      return unreadable(`The sent record ${path} is missing`);
    if (read.kind === "unreadable") return unreadable(read.reason);
    const record = parseSent(read.value);
    if (record?.run.text !== run.text || record.number !== number)
      return unreadable(`${path} is not a sent record of Run ${run.text}`);
    if (number === newest && !notSent.has(number))
      return { kind: "sent", record };
    const closedPath = notSentPath(catalogue.root, run, number);
    const closed = readCatalogueJson(catalogue.root, closedPath);
    if (closed.kind !== "read" || !isNotSent(closed.value, run, number))
      return unreadable(
        `${closedPath} does not say that the request was not sent`,
      );
  }
  return { kind: "not-sent", number: newest + 1 };
}

export function createSentRecord(
  root: string,
  { run, number, requestSha256, studio }: SentRecord,
): Promise<"created" | "exists"> {
  return createCatalogueBytes(
    root,
    sentPath(root, run, number),
    jsonBytes({ run: run.text, number, requestSha256, studio }),
  );
}

export async function recordNotSent(
  root: string,
  { run, number }: SentRecord,
  causeCode: NotSentCause,
): Promise<void> {
  await createCatalogueBytes(
    root,
    notSentPath(root, run, number),
    jsonBytes({ run: run.text, number, causeCode }),
  );
}
