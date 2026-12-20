import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type {
  commonCauses,
  EffectTransaction,
  ProgramsCapability,
  TransactionProof,
} from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { checkPorts, runChecks, setupCommand } from "../doctor/rules.ts";
import type { Check, DoctorReport, Fix, Question } from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import {
  fixesFor,
  fixesMissing,
  fixesMissingText,
  flagOf,
  ready,
  resolveValues,
  settingsFor,
  settingsOf,
  settingsWritten,
} from "../setup/rules.ts";
import type { MissingValue } from "../setup/rules.ts";
import { entryText, statusText } from "./doctor.ts";
import { readSettingsLayer } from "./keep-settings.ts";
import { coordinationCause } from "./preflight.ts";
import { setupIdentity as identity, setupStations } from "./setup-stations.ts";
import type { Wiring } from "./wiring.ts";

const settingsEffect = "settings.user";
const settingsFile = "settings.json";
const retryMilliseconds = 10_000;
const sortedEffects = [settingsEffect, ...Object.keys(checkPorts)].toSorted();
const setupEffects: readonly [string, ...string[]] = [
  sortedEffects[0] ?? settingsEffect,
  ...sortedEffects.slice(1),
];

type Domain = Pick<ProgramsCapability, "domain">;

export function lookFor(
  wiring: Pick<Wiring, "checks">,
  programs: Pick<ProgramsCapability, "inspect">,
  signal: AbortSignal,
) {
  return async () => {
    const checks = wiring.checks((request) => programs.inspect(request));
    return { checks, report: await runChecks(checks, signal) };
  };
}

export function settingsLayerOf(
  stateRoot: string,
):
  | { readonly kind: "read"; readonly value: Record<string, unknown> }
  | { readonly kind: "unreadable"; readonly cause: string } {
  const layer = readSettingsLayer(stateRoot);
  const value =
    layer.kind === "read" ? settingsOf(layer.value, new Map()) : undefined;
  return value === undefined
    ? {
        kind: "unreadable",
        cause: `The user Settings file at ${join(stateRoot, settingsFile)} cannot be read as a JSON object (${layer.kind}), so Setup cannot check or write a value.`,
      }
    : { kind: "read", value };
}

type Looked = {
  readonly checks: readonly Check[];
  readonly report: DoctorReport;
};

type Reconciled = {
  fixed: string[];
  said: string[];
  last: Looked;
  wrote: readonly string[];
  unreadable?: string;
};

type SetupWiring = Pick<
  Wiring,
  "checks" | "questions" | "prompt" | "stateRoot"
>;

function questionOption(question: Question) {
  return {
    name: flagOf(question.setting),
    aliases: [],
    summary: `${question.text} Allowed: ${question.allowed}.`,
    required: false,
    repeatable: false,
    value: {
      kind: "string",
      minLength: 1,
      maxLength: 256,
      choices: null,
      pattern: null,
    },
  } as const;
}

const noInputOption = {
  name: "--no-input",
  aliases: [],
  summary:
    "Never prompt: stop once with every value Setup cannot find, with its flag.",
  required: false,
  repeatable: false,
  value: null,
} as const;

function shownLines({ report, checks }: Looked): string {
  return `${[
    statusText(report),
    ...report.checks
      .filter((entry) => entry.status !== "pass")
      .map((entry) => entryText(entry)),
  ].join(" ")}${fixesMissingText(fixesMissing(report, checks))}`;
}

function missingText(missing: readonly MissingValue[]): string {
  return `Setup needs ${String(missing.length)} value${missing.length === 1 ? "" : "s"} it cannot find or check: ${missing
    .map(
      (value) =>
        `${value.flag} (${value.question} Allowed: ${value.allowed}; ${value.cause})`,
    )
    .join(", ")}.`;
}

function reportData(
  report: DoctorReport,
  fixed: readonly string[],
  written: readonly string[],
) {
  return { fixed, written, status: report.status, checks: report.checks };
}

async function inputsFor(
  wiring: SetupWiring,
  input: unknown,
  first: Looked,
): Promise<
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "missing"; readonly missing: readonly MissingValue[] }
  | {
      readonly kind: "ready";
      readonly written: ReadonlyMap<string, string>;
      readonly flagged: ReadonlyMap<string, string>;
    }
> {
  const given = (setting: string) => {
    const value = fieldOf(input, flagOf(setting));
    return typeof value === "string" ? value : undefined;
  };
  const asked = settingsFor(first.report, first.checks);
  if (
    asked.size === 0 &&
    wiring.questions.every((question) => given(question.setting) === undefined)
  )
    return { kind: "ready", written: new Map(), flagged: new Map() };
  const layer = settingsLayerOf(wiring.stateRoot);
  if (layer.kind === "unreadable") return layer;
  const stored = layer.value;
  const prompt = wiring.prompt;
  const values = await resolveValues(wiring.questions, asked, {
    given,
    stored: (setting) => fieldOf(stored, setting),
    ask:
      prompt?.terminal === true && fieldOf(input, "--no-input") !== true
        ? (question) => prompt.ask(question)
        : null,
  });
  if (values.missing.length > 0)
    return { kind: "missing", missing: values.missing };
  return {
    kind: "ready",
    written: values.written,
    flagged: values.flagged,
  };
}

async function writeSettings(
  transaction: EffectTransaction<string>,
  stateRoot: string,
  values: {
    readonly written: ReadonlyMap<string, string>;
    readonly flagged: ReadonlyMap<string, string>;
  },
  done: Reconciled,
): Promise<"written" | "not-needed" | "refused"> {
  const fresh = settingsLayerOf(stateRoot);
  if (fresh.kind === "unreadable") {
    done.unreadable = fresh.cause;
    done.said.push(fresh.cause);
    return "refused";
  }
  const written = settingsWritten(fresh.value, values.written, values.flagged);
  if (written.size === 0) return "not-needed";
  const settings = settingsOf(fresh.value, written) ?? fresh.value;
  const wrote = await transaction.record(
    settingsEffect,
    async () => {
      await mkdir(stateRoot, { recursive: true });
      return writeRootedFile(
        stateRoot,
        settingsFile,
        new TextEncoder().encode(`${JSON.stringify(settings, null, 2)}\n`),
      );
    },
    (result) => {
      const back = readSettingsLayer(stateRoot);
      return Promise.resolve(
        result.kind === "written" &&
          [...written].every(
            ([setting, value]) =>
              back.kind === "read" && fieldOf(back.value, setting) === value,
          ),
      );
    },
  );
  if (wrote.kind === "written") {
    done.wrote = [...written.keys()];
    return "written";
  }
  done.said.push(`The user Settings file was not written (${wrote.kind}).`);
  return "refused";
}

async function applyFix(
  transaction: EffectTransaction<string>,
  programs: Domain,
  due: { readonly id: string; readonly fix: Fix },
  done: Reconciled,
): Promise<boolean> {
  done.fixed.push(due.id);
  const ending = await transaction.record(
    due.id,
    (effect) =>
      due.fix.run((request) => programs.domain(effect).start(request)),
    (result) => Promise.resolve(result.kind === "ended"),
  );
  if (ending.kind !== "ended") {
    done.said.push(ending.cause);
    return false;
  }
  if (ending.exitCode !== 0)
    done.said.push(
      `${due.fix.program} exited ${String(ending.exitCode)}: ${ending.said}`,
    );
  return true;
}

async function reconcile(
  transaction: EffectTransaction<string>,
  run: {
    readonly first: Looked;
    readonly look: () => Promise<Looked>;
    readonly programs: Domain;
    readonly stateRoot: string;
    readonly written: ReadonlyMap<string, string>;
    readonly flagged: ReadonlyMap<string, string>;
  },
  done: Reconciled,
): Promise<void> {
  const tried = new Set<string>();
  const wrote =
    run.written.size > 0 || run.flagged.size > 0
      ? await writeSettings(transaction, run.stateRoot, run, done)
      : "not-needed";
  if (wrote !== "not-needed") tried.add(settingsEffect);
  if (wrote === "refused") return;
  let round = wrote === "written" ? await run.look() : run.first;
  done.last = round;
  let due = fixesFor(round.report, round.checks, tried);
  while (due.length > 0) {
    for (const each of due) {
      tried.add(each.id);
      if (!(await applyFix(transaction, run.programs, each, done))) return;
    }
    round = await run.look();
    done.last = round;
    due = fixesFor(round.report, round.checks, tried);
  }
  for (const effect of setupEffects)
    if (!tried.has(effect))
      await transaction.notNeeded({
        effect,
        reason: "No Setup check needed it in this run.",
      });
}

export function setup(
  state: ReturnType<typeof stateAddon>,
  wiring: SetupWiring,
) {
  return changing({
    identity,
    route: ["setup"],
    summary: `Bring this Mac to ready: run every Setup check, run the fix of each one that fails with a setup repair, then check again. Never runs a person repair, and never fixes an unknown. ${setupCommand} plan shows the fixes without running them.`,
    input: {
      ...emptyInput,
      options: [...wiring.questions.map(questionOption), noInputOption],
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: setupEffects,
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: setupStations(retryMilliseconds),
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_STATE_UNAVAILABLE"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const stopped = (looked: Looked) =>
        looked.report.status === "fail"
          ? context.result(
              {
                commandIdentity: identity,
                causeCode: "DOMAIN_SETUP_CHECK_FAILED",
              },
              {
                message: shownLines(looked),
                data: reportData(looked.report, [], []),
                effects: unchangedEffects,
              },
            )
          : context.result(
              {
                commandIdentity: identity,
                causeCode:
                  "TRANSIENT_NOT_STARTED" satisfies keyof typeof commonCauses,
              },
              {
                message: shownLines(looked),
                data: null,
                effects: unchangedEffects,
                retryDelayMilliseconds: retryMilliseconds,
              },
            );
      const settled = (
        proof: TransactionProof<string>,
        done: Reconciled,
        written: readonly string[],
      ) => {
        const finishedReady = ready(done.last.report);
        const ran = `Setup ran ${done.fixed.length === 0 ? "no fix" : done.fixed.join(", ")}${written.length === 0 ? "" : ` and wrote ${written.join(", ")}`}.${done.said.map((line) => ` ${line}`).join("")}`;
        const finished = (
          causeCode: "SUCCESS_COMPLETED" | "SUCCESS_UNCHANGED",
        ) =>
          context.result(
            {
              commandIdentity: identity,
              causeCode,
            },
            {
              message: `${ran} ${statusText(done.last.report)}`,
              data: reportData(done.last.report, done.fixed, written),
              transaction: proof,
            },
          );
        const handedOff = (
          causeCode:
            | "DOMAIN_SETUP_UNFINISHED"
            | "DOMAIN_CHANGE_UNCONFIRMED"
            | "DOMAIN_CHANGE_PARTIAL",
        ) =>
          context.result(
            { commandIdentity: identity, causeCode },
            {
              message: `${ran} ${shownLines(done.last)}`,
              data: null,
              transaction: proof,
            },
          );
        switch (proof.transactionState) {
          case "unchanged":
            if (done.unreadable !== undefined)
              return refuse("DOMAIN_STATE_UNREADABLE", ran);
            return finishedReady
              ? finished(
                  "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
                )
              : refuse("DOMAIN_STATE_UNAVAILABLE", ran);
          case "completed":
            return finishedReady
              ? finished(
                  "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
                )
              : handedOff("DOMAIN_SETUP_UNFINISHED");
          case "unknown":
            return handedOff("DOMAIN_CHANGE_UNCONFIRMED");
          case "partially-completed":
            return handedOff("DOMAIN_CHANGE_PARTIAL");
          default: {
            const unhandled: never = proof;
            return unhandled;
          }
        }
      };
      const look = lookFor(wiring, context.programs, context.signal);
      const first = await look();
      const inputs = await inputsFor(wiring, input, first);
      if (inputs.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", inputs.cause);
      if (inputs.kind === "missing")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_SETUP_INPUT_NEEDED" },
          {
            message: missingText(inputs.missing),
            data: { missing: inputs.missing },
            effects: unchangedEffects,
          },
        );
      if (
        inputs.written.size === 0 &&
        fixesFor(first.report, first.checks, new Set()).length === 0 &&
        !ready(first.report)
      )
        return stopped(first);
      const done: Reconciled = { fixed: [], said: [], last: first, wrote: [] };
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "setup", key: "this-mac" }] },
          supersedeUnresolved: true,
        },
        (transaction) =>
          reconcile(
            transaction,
            {
              first,
              look,
              programs: context.programs,
              stateRoot: wiring.stateRoot,
              written: inputs.written,
              flagged: inputs.flagged,
            },
            done,
          ),
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Setup changed nothing: ${outcome.kind}.`,
        );
      return settled(outcome.proof, done, done.wrote);
    },
  });
}
