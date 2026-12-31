import { stripVTControlCharacters } from "node:util";
import { fieldOf } from "../pack/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import { parseStrictJson } from "../shared/strict-text.ts";

type Named = { readonly id: string; readonly title: string };

type ListedSource = {
  readonly id: string;
  readonly title: string;
  readonly isReady: boolean;
};

export type ListedJob = {
  readonly id: string;
  readonly state: "running" | "completed" | "failed";
};

const idPattern = /^[A-Za-z0-9][\w-]*$/;
const readyStatus = 2;
const unreadableType = "unknown";
const onlyOffered = "suggested";
const errorTextLimit = 300;

export function isPinned(stdout: string, version: string): boolean {
  const [first = ""] = stripVTControlCharacters(stdout).split("\n");
  return first.trim() === `nlm version ${version}`;
}

function jsonIn(stdout: string): unknown {
  const parsed = parseStrictJson(
    new TextEncoder().encode(stripVTControlCharacters(stdout)),
  );
  return parsed.kind === "ok" ? parsed.value : undefined;
}

function idOf(raw: unknown, key: string): string | undefined {
  const id = fieldOf(raw, key);
  return typeof id === "string" && idPattern.test(id) ? id : undefined;
}

function listIn<Row>(
  stdout: string,
  rowOf: (raw: unknown) => Row | undefined,
): readonly Row[] | undefined {
  const raw = jsonIn(stdout);
  if (!Array.isArray(raw)) return undefined;
  const rows: Row[] = [];
  for (const each of raw) {
    const row = rowOf(each);
    if (row === undefined) return undefined;
    rows.push(row);
  }
  return rows;
}

function namedIn(raw: unknown): Named | undefined {
  const id = idOf(raw, "id");
  const title = fieldOf(raw, "title");
  return id === undefined || typeof title !== "string"
    ? undefined
    : { id, title };
}

export function notebooksIn(stdout: string): readonly Named[] | undefined {
  return listIn(stdout, namedIn);
}

export function sourcesIn(stdout: string): readonly ListedSource[] | undefined {
  return listIn(stdout, (raw) => {
    const named = namedIn(raw);
    return named === undefined
      ? undefined
      : { ...named, isReady: fieldOf(raw, "status") === readyStatus };
  });
}

function stateOf(status: string): ListedJob["state"] {
  return status === "completed" || status === "failed" ? status : "running";
}

export function jobsIn(
  stdout: string,
  type: string,
): readonly ListedJob[] | undefined {
  const rows = listIn(stdout, (raw) => {
    const id = idOf(raw, "artifact_id");
    const listedType = fieldOf(raw, "type");
    const status = fieldOf(raw, "status");
    return id === undefined ||
      typeof listedType !== "string" ||
      typeof status !== "string"
      ? undefined
      : { listedType, status, job: { id, state: stateOf(status) } };
  });
  return rows
    ?.filter(
      ({ listedType, status }) =>
        [type, unreadableType].includes(listedType) && status !== onlyOffered,
    )
    .map(({ job }) => job);
}

export function madeIn(
  stdout: string,
  key: "notebook_id" | "source_id" | "artifact_id",
): string | undefined {
  return idOf(jsonIn(stdout), key);
}

export function errorIn(stdout: string): string | undefined {
  const raw = jsonIn(stdout);
  const error = fieldOf(raw, "error");
  if (fieldOf(raw, "status") !== "error" || typeof error !== "string")
    return undefined;
  const line = removeAccounts(error)
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/\.+$/u, "");
  return line === "" ? undefined : line.slice(0, errorTextLimit);
}

export function isLimitAnswer(stdout: string): boolean {
  return errorIn(stdout)?.startsWith("Rate limited") === true;
}

function resetOf(raw: unknown): number | null {
  const resetsAt = fieldOf(raw, "resets_at");
  const time = typeof resetsAt === "string" ? Date.parse(resetsAt) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

export function limitEndIn(stdout: string): string | null {
  const windows = fieldOf(jsonIn(stdout), "windows");
  if (!Array.isArray(windows)) return null;
  let latest: number | null = null;
  for (const each of windows) {
    const used = fieldOf(each, "percent_used");
    const isUsedUp =
      fieldOf(each, "percent_remaining") === 0 ||
      (typeof used === "number" && used >= 100);
    if (!isUsedUp) continue;
    const reset = resetOf(each);
    if (reset === null) return null;
    latest = Math.max(latest ?? reset, reset);
  }
  return latest === null ? null : new Date(latest).toISOString();
}
