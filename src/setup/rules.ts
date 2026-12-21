import { setupCommand } from "../doctor/rules.ts";
import type {
  Check,
  DoctorReport,
  BytesQuestion,
  Fix,
  Question,
} from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";

const readyStatuses: readonly string[] = ["pass", "warn", "not set up"];

export function ready(report: DoctorReport): boolean {
  return readyStatuses.includes(report.status);
}

type DueFix = { readonly id: string; readonly fix: Fix };

export function fixesFor(
  report: DoctorReport,
  checks: readonly Check[],
  tried: ReadonlySet<string>,
): readonly DueFix[] {
  return report.checks.flatMap((entry) => {
    const fix = checks.find((check) => check.id === entry.id)?.fix;
    return entry.status === "fail" &&
      entry.repair.applicability === "setup" &&
      fix !== undefined &&
      !tried.has(entry.id)
      ? [{ id: entry.id, fix }]
      : [];
  });
}

export type SignInRule = "start" | "no-input" | "stopped";

export function findFix(
  report: DoctorReport,
  checks: readonly Check[],
  tried: ReadonlySet<string>,
  signIns: SignInRule,
): DueFix | undefined {
  return fixesFor(report, checks, tried).find(
    ({ fix }) => !fix.person || signIns === "start",
  );
}

export function signInsWaitText(
  report: DoctorReport,
  checks: readonly Check[],
  signIns: SignInRule,
): string {
  const held = fixesFor(report, checks, new Set())
    .filter(({ fix }) => fix.person)
    .map(({ id }) => id)
    .join(", ");
  if (held === "") return "";
  switch (signIns) {
    case "start":
      return "";
    case "no-input":
      return ` With --no-input Setup starts no sign-in: ${held}. Run ${setupCommand} without --no-input once the person is at the screen.`;
    case "stopped":
      return ` Setup starts no more sign-ins in this run: ${held}.`;
    default: {
      const unhandled: never = signIns;
      return unhandled;
    }
  }
}

export function fixesMissing(
  report: DoctorReport,
  checks: readonly Check[],
): readonly { readonly id: string; readonly action: string }[] {
  return repairsOf(report, "setup").filter(({ id }) => {
    const check = checks.find((each) => each.id === id);
    return check?.fix === undefined && (check?.settings ?? []).length === 0;
  });
}

export function fixesMissingText(
  missing: readonly { readonly id: string }[],
): string {
  return missing.length === 0
    ? ""
    : ` Nothing Setup can run yet: ${missing.map(({ id }) => id).join(", ")}.`;
}

export function waitsOnFixes(
  report: DoctorReport,
  checks: readonly Check[],
  due: readonly DueFix[],
): readonly string[] {
  const waiting = new Set(due.map((each) => each.id));
  const again: string[] = [];
  for (const entry of report.checks) {
    const requires = checks.find((check) => check.id === entry.id)?.requires;
    if (
      entry.status === "unknown" &&
      requires?.some((id) => waiting.has(id)) === true
    ) {
      waiting.add(entry.id);
      again.push(entry.id);
    }
  }
  return again;
}

export function fixesOnWait(
  report: DoctorReport,
  checks: readonly Check[],
): readonly DueFix[] {
  const open = new Set<string>();
  return report.checks.flatMap((entry) => {
    const check = checks.find((each) => each.id === entry.id);
    if (entry.status === "fail") open.add(entry.id);
    if (
      entry.status !== "unknown" ||
      check?.requires.some((id) => open.has(id)) !== true
    )
      return [];
    open.add(entry.id);
    return check.fix === undefined ? [] : [{ id: entry.id, fix: check.fix }];
  });
}

export function repairsOf(
  report: DoctorReport,
  applicability: "setup" | "person",
): readonly { readonly id: string; readonly action: string }[] {
  return report.checks.flatMap((entry) =>
    entry.status === "fail" && entry.repair.applicability === applicability
      ? [{ id: entry.id, action: entry.repair.action }]
      : [],
  );
}

export function settingsFor(
  report: DoctorReport,
  checks: readonly Check[],
): ReadonlySet<string> {
  const open = new Set(
    report.checks
      .filter((entry) => entry.status === "fail" || entry.status === "unknown")
      .map((entry) => entry.id),
  );
  return new Set(
    checks.flatMap((check) =>
      open.has(check.id) ? (check.settings ?? []) : [],
    ),
  );
}

export function flagOf(setting: string): string {
  return `--${setting}`;
}

export type MissingValue = {
  readonly setting: string | null;
  readonly question: string;
  readonly allowed: string;
  readonly flag: string;
  readonly cause: string;
};

function missingOf(question: Question, cause: string): MissingValue {
  return {
    setting: question.setting,
    question: question.text,
    allowed: question.allowed,
    flag: flagOf(question.setting),
    cause,
  };
}

export function missingBytes(
  question: BytesQuestion,
  cause: string,
): MissingValue {
  return {
    setting: null,
    question: question.text,
    allowed: question.allowed,
    flag: flagOf(question.flag),
    cause,
  };
}

export function flagsNotReadText(
  files: readonly BytesQuestion[],
  report: DoctorReport,
  fixed: readonly string[],
): string {
  return files
    .filter(
      ({ check }) =>
        !fixed.includes(check) &&
        report.checks.some(
          (entry) =>
            entry.id === check &&
            (entry.status === "pass" || entry.status === "warn"),
        ),
    )
    .map(
      ({ flag, check }) =>
        ` Setup did not use ${flagOf(flag)}: ${check} already passes.`,
    )
    .join("");
}

type ValueSources = {
  given(setting: string): string | undefined;
  stored(setting: string): unknown;
  readonly ask: ((question: Question) => Promise<string | undefined>) | null;
};

export function valueParsed(question: Question, stored: unknown): boolean {
  return typeof stored === "string" && question.parse(stored).ok;
}

type Resolution =
  | { readonly kind: "kept" }
  | { readonly kind: "write"; readonly value: string }
  | { readonly kind: "missing"; readonly value: MissingValue };

function checkedAnswer(
  question: Question,
  answer: string | undefined,
  stored: unknown,
): Resolution {
  if (answer === undefined)
    return {
      kind: "missing",
      value: missingOf(
        question,
        stored === undefined ? "not set" : "the user Setting fails its check",
      ),
    };
  const parsed = question.parse(answer);
  if (!parsed.ok)
    return { kind: "missing", value: missingOf(question, parsed.cause) };
  return parsed.value === stored
    ? { kind: "kept" }
    : { kind: "write", value: parsed.value };
}

async function resolutionOf(
  question: Question,
  asked: ReadonlySet<string>,
  sources: ValueSources,
): Promise<Resolution> {
  const given = sources.given(question.setting);
  const stored = sources.stored(question.setting);
  if (given !== undefined) return checkedAnswer(question, given, stored);
  if (!asked.has(question.setting) || valueParsed(question, stored))
    return { kind: "kept" };
  return checkedAnswer(question, await sources.ask?.(question), stored);
}

function flagValue(
  question: Question,
  given: string | undefined,
): string | undefined {
  if (given === undefined) return undefined;
  const parsed = question.parse(given);
  return parsed.ok ? parsed.value : undefined;
}

export async function resolveValues(
  questions: readonly Question[],
  asked: ReadonlySet<string>,
  sources: ValueSources,
): Promise<{
  readonly written: ReadonlyMap<string, string>;
  readonly flagged: ReadonlyMap<string, string>;
  readonly missing: readonly MissingValue[];
}> {
  const written = new Map<string, string>();
  const flagged = new Map<string, string>();
  const missing: MissingValue[] = [];
  for (const question of questions) {
    const resolved = await resolutionOf(question, asked, sources);
    if (resolved.kind === "write")
      written.set(question.setting, resolved.value);
    if (resolved.kind === "missing") missing.push(resolved.value);
    const flag = flagValue(question, sources.given(question.setting));
    if (resolved.kind !== "missing" && flag !== undefined)
      flagged.set(question.setting, flag);
  }
  return { written, flagged, missing };
}

export function settingsChanged(
  fresh: unknown,
  written: ReadonlyMap<string, string>,
  flagged: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  return new Map(
    [
      ...written,
      ...[...flagged].filter(
        ([setting, value]) => fieldOf(fresh, setting) !== value,
      ),
    ].toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

export function settingsOf(
  stored: unknown,
  written: ReadonlyMap<string, string>,
): Record<string, unknown> | undefined {
  if (stored === undefined) return Object.fromEntries(written);
  if (typeof stored !== "object" || stored === null || Array.isArray(stored))
    return undefined;
  return { ...stored, ...Object.fromEntries(written) };
}
