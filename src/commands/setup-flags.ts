import { basename, dirname, resolve } from "node:path";
import {
  readRootedFile,
  type RootedFileResult,
} from "agent-cli-kernel/rooted-file";
import type {
  Check,
  DoctorReport,
  BytesQuestion,
  FlagBytes,
  Question,
} from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import {
  flagOf,
  missingBytes,
  resolveValues,
  settingsFor,
} from "../setup/rules.ts";
import type { MissingValue, SignInRule } from "../setup/rules.ts";
import { settingsLayerOf } from "./setup-settings.ts";
import type { Wiring } from "./wiring.ts";

const fileLimitBytes = 64 * 1024;

type InputWiring = Pick<
  Wiring,
  "questions" | "files" | "prompt" | "stateRoot" | "workingFolder"
>;

export type ChecksAndReport = {
  readonly checks: readonly Check[];
  readonly report: DoctorReport;
};

type Values = {
  readonly written: ReadonlyMap<string, string>;
  readonly flagged: ReadonlyMap<string, string>;
};

function textOption(
  name: string,
  asks: { readonly text: string; readonly allowed: string },
  maxLength: number,
) {
  return {
    name: flagOf(name),
    aliases: [],
    summary: `${asks.text} Allowed: ${asks.allowed}.`,
    required: false,
    repeatable: false,
    value: {
      kind: "string",
      minLength: 1,
      maxLength,
      choices: null,
      pattern: null,
    },
  } as const;
}

const noInputOption = {
  name: "--no-input",
  aliases: [],
  summary:
    "Never prompt and start no sign-in: stop once with every value Setup cannot find, with its flag, and list the sign-ins.",
  required: false,
  repeatable: false,
  value: null,
} as const;

export function setupFlags(wiring: Pick<Wiring, "questions" | "files">) {
  return [
    ...wiring.questions.map((question) =>
      textOption(question.setting, question, 256),
    ),
    ...wiring.files.map((file) => textOption(file.flag, file, 4096)),
    noInputOption,
  ];
}

export function signInRuleFor(input: unknown): SignInRule {
  return fieldOf(input, noInputOption.name) === true ? "no-input" : "start";
}

function flagText(input: unknown, name: string): string | undefined {
  const value = fieldOf(input, flagOf(name));
  return typeof value === "string" ? value : undefined;
}

type FileRead =
  | RootedFileResult
  | { readonly kind: "unopened"; readonly code: string };

function fileAt(path: string): FileRead {
  try {
    return readRootedFile(dirname(path), basename(path), fileLimitBytes);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    if (typeof code === "string") return { kind: "unopened", code };
    throw error;
  }
}

function fileProblem(
  question: BytesQuestion,
  read: FileRead,
): string | undefined {
  switch (read.kind) {
    case "missing":
      return "no file is at that path";
    case "unopened":
      return `it cannot be read (${read.code})`;
    case "refused":
      return `it is not a regular file of at most ${String(fileLimitBytes / 1024)} KiB (${read.reason})`;
    case "read": {
      const parsed = question.parse(read.bytes);
      return parsed.ok ? undefined : parsed.cause;
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

function filesFrom(
  wiring: InputWiring,
  input: unknown,
): { readonly given: FlagBytes; readonly missing: readonly MissingValue[] } {
  const given = new Map<string, Uint8Array>();
  const missing: MissingValue[] = [];
  for (const question of wiring.files) {
    const path = flagText(input, question.flag);
    if (path === undefined) continue;
    const read = fileAt(resolve(wiring.workingFolder, path));
    const problem = fileProblem(question, read);
    if (problem !== undefined) missing.push(missingBytes(question, problem));
    else if (read.kind === "read") given.set(question.flag, read.bytes);
  }
  return { given, missing };
}

async function valuesFor(
  wiring: InputWiring,
  input: unknown,
  asked: ReadonlySet<string>,
  ask: ((question: Question) => Promise<string | undefined>) | null,
): Promise<
  | { readonly kind: "unreadable"; readonly cause: string }
  | (Values & {
      readonly kind: "resolved";
      readonly missing: readonly MissingValue[];
    })
> {
  const given = (setting: string) => flagText(input, setting);
  if (
    asked.size === 0 &&
    wiring.questions.every((question) => given(question.setting) === undefined)
  )
    return {
      kind: "resolved",
      written: new Map(),
      flagged: new Map(),
      missing: [],
    };
  const layer = settingsLayerOf(wiring.stateRoot);
  if (layer.kind === "unreadable") return layer;
  const stored = layer.value;
  return {
    kind: "resolved",
    ...(await resolveValues(wiring.questions, asked, {
      given,
      stored: (setting) => fieldOf(stored, setting),
      ask,
    })),
  };
}

type Stop =
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "missing"; readonly missing: readonly MissingValue[] };

export async function flagBytesFor(
  wiring: InputWiring,
  input: unknown,
): Promise<Stop | { readonly kind: "ready"; readonly files: FlagBytes }> {
  const files = filesFrom(wiring, input);
  if (files.missing.length === 0) return { kind: "ready", files: files.given };
  const values = await valuesFor(
    wiring,
    input,
    new Set(wiring.questions.map(({ setting }) => setting)),
    null,
  );
  return values.kind === "unreadable"
    ? values
    : { kind: "missing", missing: [...files.missing, ...values.missing] };
}

export async function settingValuesFor(
  wiring: InputWiring,
  input: unknown,
  first: ChecksAndReport,
): Promise<Stop | (Values & { readonly kind: "ready" })> {
  const prompt = wiring.prompt;
  const values = await valuesFor(
    wiring,
    input,
    settingsFor(first.report, first.checks),
    prompt?.terminal === true && signInRuleFor(input) === "start"
      ? (question) => prompt.ask(question)
      : null,
  );
  if (values.kind === "unreadable") return values;
  return values.missing.length > 0
    ? { kind: "missing", missing: values.missing }
    : { kind: "ready", written: values.written, flagged: values.flagged };
}

export function missingText(
  missing: readonly MissingValue[],
  person: readonly { readonly id: string; readonly action: string }[],
): string {
  const values = `Setup needs ${String(missing.length)} value${missing.length === 1 ? "" : "s"} it cannot find or check: ${missing
    .map(
      (value) =>
        `${value.flag} (${value.question} Allowed: ${value.allowed}; ${value.cause})`,
    )
    .join(", ")}.`;
  return person.length === 0
    ? values
    : `${values} It also needs the person for ${person.map(({ id, action }) => `${id}: ${action}`).join("; ")}.`;
}
