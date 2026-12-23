import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type {
  commonCauses,
  EffectTransaction,
  ProgramsCapability,
  TransactionProof,
} from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { checkPorts, runChecks, setupCommand } from "../doctor/rules.ts";
import type { DoctorReport, FixEnding, FlagBytes } from "../doctor/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import {
  flagsNotReadText,
  fixesMissing,
  fixesMissingText,
  findFix,
  ready,
  repairsOf,
  settingsChanged,
  signInsWaitText,
} from "../setup/rules.ts";
import type {
  MissingValue,
  SettingValues,
  SignInRule,
} from "../setup/rules.ts";
import { entryText, statusText } from "./doctor.ts";
import { coordinationCause } from "./preflight.ts";
import {
  flagBytesFor,
  settingValuesFor,
  missingText,
  signInRuleFor,
  setupFlags,
} from "./setup-flags.ts";
import type { ChecksAndReport } from "./setup-flags.ts";
import {
  writeSettings,
  writeMissingSetting,
  settingsLayerOf,
} from "./setup-settings.ts";
import { setupIdentity as identity, setupStations } from "./setup-stations.ts";
import type { Wiring } from "./wiring.ts";

const settingsEffect = "settings.user";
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
  files: FlagBytes = new Map(),
) {
  return async (): Promise<ChecksAndReport> => {
    const checks = wiring.checks((request) => programs.inspect(request), files);
    return { checks, report: await runChecks(checks, signal) };
  };
}

type Reconciled = {
  fixed: string[];
  said: string[];
  last: ChecksAndReport;
  wrote: readonly string[];
  signIns: SignInRule;
  unreadable?: string;
  stepFailed: boolean;
};

type SetupWiring = Pick<
  Wiring,
  "checks" | "questions" | "files" | "prompt" | "stateRoot" | "workingFolder"
>;

function shownLines(
  { report, checks }: ChecksAndReport,
  signIns: SignInRule,
): string {
  return `${[
    statusText(report),
    ...report.checks
      .filter((entry) => entry.status !== "pass")
      .map((entry) => entryText(entry)),
  ].join(
    " ",
  )}${fixesMissingText(fixesMissing(report, checks))}${signInsWaitText(report, checks, signIns)}`;
}

function reportData(
  report: DoctorReport,
  fixed: readonly string[],
  written: readonly string[],
) {
  return { fixed, written, status: report.status, checks: report.checks };
}

async function writeValues(
  transaction: EffectTransaction<string>,
  stateRoot: string,
  values: SettingValues,
  done: Reconciled,
): Promise<"written" | "not-needed" | "refused"> {
  const fresh = settingsLayerOf(stateRoot);
  if (fresh.kind === "unreadable") {
    done.unreadable = fresh.cause;
    done.said.push(fresh.cause);
    return "refused";
  }
  const written = settingsChanged(fresh.value, values);
  if (written.size === 0) return "not-needed";
  const save = await transaction.record(
    settingsEffect,
    () =>
      Promise.resolve(
        writeSettings(stateRoot, (stored) => settingsChanged(stored, values)),
      ),
    ({ kind }) => Promise.resolve(kind === "saved"),
  );
  if (save.kind === "saved") {
    done.wrote = [...written.keys()];
    return "written";
  }
  done.said.push(
    save.kind === "unreadable"
      ? save.cause
      : `The user Settings file was not written (${save.reason}).`,
  );
  return "refused";
}

async function applyFix(
  transaction: EffectTransaction<string>,
  run: { readonly programs: Domain; readonly stateRoot: string },
  due: NonNullable<ReturnType<typeof findFix>>,
  done: Reconciled,
): Promise<boolean> {
  const ending = await transaction.record(
    due.id,
    async (effect) => {
      done.fixed.push(due.id);
      const ran: FixEnding = await due.fix.run((request) =>
        run.programs.domain(effect).start(request),
      );
      if (ran.kind !== "setting") return ran;
      const save = writeMissingSetting(run.stateRoot, ran);
      const note = save.kind === "saved" ? ran.saved?.() : undefined;
      if (note?.kind === "stuck") done.said.push(note.said);
      return save;
    },
    (result) => Promise.resolve(result.kind !== "unconfirmed"),
  );
  switch (ending.kind) {
    case "ended":
      if (ending.exitCode !== 0)
        done.said.push(
          `${due.fix.program} exited ${String(ending.exitCode)}: ${ending.said}`,
        );
      return true;
    case "person":
      done.said.push(ending.said);
      if (ending.signIns === "stop" && done.signIns === "start")
        done.signIns = "stopped";
      return true;
    case "saved":
      done.wrote = [...done.wrote, ending.setting];
      return true;
    case "unconfirmed":
      done.said.push(ending.cause);
      return false;
    default: {
      const unhandled: never = ending;
      return unhandled;
    }
  }
}

async function reconcile(
  transaction: EffectTransaction<string>,
  run: {
    readonly first: ChecksAndReport;
    readonly look: () => Promise<ChecksAndReport>;
    readonly programs: Domain;
    readonly stateRoot: string;
    readonly values: SettingValues;
  },
  done: Reconciled,
): Promise<void> {
  const tried = new Set<string>();
  const wrote =
    run.values.written.size > 0 || run.values.flagged.size > 0
      ? await writeValues(transaction, run.stateRoot, run.values, done)
      : "not-needed";
  if (wrote !== "not-needed") tried.add(settingsEffect);
  if (wrote === "refused") return;
  const waiting =
    findFix(run.first.report, run.first.checks, tried, done.signIns) !==
    undefined;
  let round = wrote === "written" || waiting ? await run.look() : run.first;
  done.last = round;
  let due = findFix(round.report, round.checks, tried, done.signIns);
  while (due !== undefined) {
    tried.add(due.id);
    if (!(await applyFix(transaction, run, due, done))) return;
    round = await run.look();
    done.last = round;
    due = findFix(round.report, round.checks, tried, done.signIns);
  }
  for (const effect of setupEffects)
    if (!tried.has(effect))
      await transaction.notNeeded({
        effect,
        reason: "No Setup check needed it in this run.",
      });
}

function stopText(
  outcome: { readonly workFailed: boolean; readonly storageFailure?: string },
  thrown: unknown,
): readonly string[] {
  const { workFailed, storageFailure } = outcome;
  const reason = thrown instanceof Error ? thrown.message : String(thrown);
  const ownReason = workFailed && reason !== storageFailure;
  return [
    ...(ownReason
      ? [
          `Setup stopped early: ${removeAccounts(reason)}. Repair what that names, then run ${setupCommand} again.`,
        ]
      : []),
    ...(storageFailure === undefined
      ? []
      : [
          `Setup could not write its record of this run (${removeAccounts(storageFailure)})${workFailed && !ownReason ? ", so it stopped early" : ""}. Check that your user can write in its state folder and that the disk has room, then run ${setupCommand} again.`,
        ]),
  ];
}

export function setup(
  state: ReturnType<typeof stateAddon>,
  wiring: SetupWiring,
) {
  return changing({
    identity,
    route: ["setup"],
    summary: `Bring this Mac to ready: run every Setup check, run the fix of each one that fails with a setup repair, one at a time, and check again after each. A fix that signs in opens a browser and waits for the person. Never runs a person repair, and never fixes an unknown. ${setupCommand} plan shows the fixes without running them.`,
    input: {
      ...emptyInput,
      options: setupFlags(wiring),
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
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const needed = (
        missing: readonly MissingValue[],
        person: ReturnType<typeof repairsOf>,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_SETUP_INPUT_NEEDED" },
          {
            message: missingText(missing, person),
            data: { missing, person },
            effects: unchangedEffects,
          },
        );
      const signIns: SignInRule = signInRuleFor(input);
      const stopped = (looked: ChecksAndReport) =>
        looked.report.status === "fail"
          ? context.result(
              {
                commandIdentity: identity,
                causeCode: "DOMAIN_SETUP_CHECK_FAILED",
              },
              {
                message: `${shownLines(looked, signIns)}${unused(looked.report, [])}`,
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
                message: `${shownLines(looked, signIns)}${unused(looked.report, [])}`,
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
        const ran = `Setup ran ${done.fixed.length === 0 ? "no fix" : done.fixed.join(", ")}${written.length === 0 ? "" : ` and wrote ${written.join(", ")}`}.${done.said.map((line) => ` ${line}`).join("")}${unused(done.last.report, done.fixed)}`;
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
              message: `${ran} ${shownLines(done.last, done.signIns)}`,
              data: null,
              transaction: proof,
            },
          );
        switch (proof.transactionState) {
          case "unchanged":
            if (done.unreadable !== undefined)
              return refuse("DOMAIN_STATE_UNREADABLE", ran);
            if (done.stepFailed) return refuse("DOMAIN_STEP_FAILED", ran);
            if (finishedReady)
              return finished(
                "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
              );
            return done.said.length > 0
              ? refuse("DOMAIN_STATE_UNAVAILABLE", ran)
              : stopped(done.last);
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
      const given = await flagBytesFor(wiring, input);
      if (given.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", given.cause);
      if (given.kind === "missing") return needed(given.missing, []);
      const unused = (report: DoctorReport, fixed: readonly string[]) =>
        flagsNotReadText(
          wiring.files.filter(({ flag }) => given.files.has(flag)),
          report,
          fixed,
        );
      const look = lookFor(
        wiring,
        context.programs,
        context.signal,
        given.files,
      );
      const first = await look();
      const inputs = await settingValuesFor(wiring, input, first);
      if (inputs.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", inputs.cause);
      if (inputs.kind === "missing")
        return needed(inputs.missing, repairsOf(first.report, "person"));
      if (
        inputs.written.size === 0 &&
        findFix(first.report, first.checks, new Set(), signIns) === undefined &&
        !ready(first.report)
      )
        return stopped(first);
      const done: Reconciled = {
        fixed: [],
        said: [],
        last: first,
        wrote: [],
        signIns,
        stepFailed: false,
      };
      let thrown: unknown;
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
              values: inputs,
            },
            done,
          ).catch((error: unknown) => {
            thrown = error;
            throw error;
          }),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(
          refused.causeCode,
          `Setup changed nothing. ${refused.message}`,
        );
      }
      done.said.push(...stopText(outcome, thrown));
      done.stepFailed =
        outcome.workFailed && outcome.storageFailure === undefined;
      return settled(outcome.proof, done, done.wrote);
    },
  });
}
