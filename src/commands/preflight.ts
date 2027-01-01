import type { KeepCopy } from "../keep/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ProgramsCapability, RecordedEffect } from "agent-cli-kernel";
import type { Refusal } from "agent-cli-kernel/addons/state";
import type { Parsed } from "../pack/rules.ts";
import type {
  Adapter,
  KeepPort,
  Ports,
  SignInPort,
  StudioPort,
} from "../shared/ports.ts";
import { decideSignIn } from "../studio/rules.ts";
import { admitJob } from "./studio-job.ts";
import { causeFrom, messageText, stateText } from "./change-ending.ts";
import type { ChangeEnding } from "./change-ending.ts";

export type CauseRefused<C extends string> = {
  readonly ok: false;
  readonly causeCode: C;
  readonly message: string;
};

export function adapterFor<P>(
  adapter: Adapter<P>,
  port: string,
):
  | { readonly ok: true; readonly port: P }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING"> {
  switch (adapter.kind) {
    case "ready":
      return { ok: true, port: adapter.port };
    case "missing":
      return {
        ok: false,
        causeCode: "DOMAIN_ADAPTER_MISSING",
        message:
          adapter.cause ??
          `The ${port} Port has no Adapter in this release: the ${adapter.module} module arrives in a later release.`,
      };
    default: {
      const unhandled: never = adapter;
      return unhandled;
    }
  }
}

type KeepEffect<E extends string> = {
  current: RecordedEffect<E> | undefined;
};

function keepFrom(
  made: Parsed<KeepPort>,
):
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<"DOMAIN_KEEP_REFUSED"> {
  return made.ok
    ? { ok: true, port: made.value }
    : {
        ok: false,
        causeCode: "DOMAIN_KEEP_REFUSED",
        message: `${made.cause}. ${made.repair}`,
      };
}

function resolveKeepAdapter(
  adapter: Ports["keep"],
  programs: {
    readonly inspect: ProgramsCapability["inspect"];
    readonly write: ProgramsCapability["inspect"];
  },
):
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED"> {
  switch (adapter.kind) {
    case "per-run":
      return keepFrom(adapter.make(programs));
    case "client":
      return keepFrom(adapter.make());
    case "ready":
    case "missing":
      return adapterFor(adapter, "Keep");
    default: {
      const unhandled: never = adapter;
      return unhandled;
    }
  }
}

export async function stepResult<T>(
  check: () => Promise<T>,
): Promise<
  { readonly ok: true; readonly value: T } | CauseRefused<"DOMAIN_STEP_FAILED">
> {
  try {
    return { ok: true, value: await check() };
  } catch (error) {
    return {
      ok: false,
      causeCode: "DOMAIN_STEP_FAILED",
      message: `A check failed before anything changed: ${causeFrom(error).reason}.`,
    };
  }
}

export function keepInspectFor(
  adapter: Ports["keep"],
  inspect: ProgramsCapability["inspect"],
):
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED"> {
  return resolveKeepAdapter(adapter, {
    inspect,
    write: () =>
      Promise.reject(
        new Error("A read-only Keep check never writes to Drive."),
      ),
  });
}

type KeepReadyTarget = {
  readonly folder: string | undefined;
  readonly contentHash: string | undefined;
  readonly copy?: KeepCopy | undefined;
};

type KeepRefusedReadiness = Extract<
  Awaited<ReturnType<KeepPort["ready"]>>,
  { readonly kind: "refused" }
>;

export function keepReadyRefusal(
  readiness: KeepRefusedReadiness,
  target: KeepReadyTarget,
  settingFolder: string | undefined,
): string {
  const { folder, contentHash } = target;
  if (
    folder === undefined ||
    contentHash === undefined ||
    folder === settingFolder ||
    readiness.folderProblem === undefined
  )
    return `${readiness.cause}. ${readiness.repair}`;
  let problem: string;
  switch (readiness.folderProblem) {
    case "missing":
      problem = "is missing in Drive";
      break;
    case "not-folder":
      problem = "is not a Drive folder";
      break;
    case "read-only":
      problem = "is not writable by this account";
      break;
    case "in-bin":
      problem = "is in Drive's bin";
      break;
    default: {
      const unhandled: never = readiness.folderProblem;
      return unhandled;
    }
  }
  return `This copy was started in the pinned Keep folder ${folder}, which ${problem}; changing the keep-folder Setting does not move it. Bring folder ${folder} back or give this account access to it; or, when it is gone for good, check Drive for an unfinished folder named ${contentHash}, then move catalogue/keep-places/${contentHash}.json under the state folder aside and run this command again.`;
}

export async function keepFor<E extends string>(
  adapter: Ports["keep"],
  programs: Pick<ProgramsCapability, "inspect" | "domain">,
  effect: KeepEffect<E>,
  target?: KeepReadyTarget,
  folderMayBeMissing = false,
): Promise<
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<
      "DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED" | "DOMAIN_STEP_FAILED"
    >
> {
  const resolved = resolveKeepAdapter(adapter, {
    inspect: programs.inspect,
    write: (request) =>
      effect.current === undefined
        ? Promise.reject(
            new Error(
              "The Keep Port writes to Drive only inside the keep.copy effect.",
            ),
          )
        : programs.domain(effect.current).start(request),
  });
  if (!resolved.ok) return resolved;
  const refusal =
    target?.copy === undefined
      ? null
      : (resolved.port.refusalFor?.(target.copy) ?? null);
  if (refusal !== null)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${refusal.cause}. ${refusal.repair}.`,
    };
  const looked = await stepResult(() => resolved.port.ready(target?.folder));
  if (!looked.ok) return looked;
  const readiness = looked.value;
  return readiness.kind === "ready" ||
    (folderMayBeMissing && readiness.folderProblem !== undefined)
    ? { ok: true, port: resolved.port }
    : {
        ok: false,
        causeCode: "DOMAIN_KEEP_REFUSED",
        message: keepReadyRefusal(
          readiness,
          target ?? { folder: undefined, contentHash: undefined },
          resolved.port.keepFolder,
        ),
      };
}

async function signInRefusal(
  port: SignInPort,
): Promise<CauseRefused<
  "DOMAIN_SIGN_IN_NEEDED" | "DOMAIN_STEP_FAILED"
> | null> {
  const looked = await stepResult(() => port.check());
  if (!looked.ok) return looked;
  const proved = decideSignIn(looked.value);
  return proved.ok
    ? null
    : {
        ok: false,
        causeCode: "DOMAIN_SIGN_IN_NEEDED",
        message: `${proved.cause}. ${proved.repair}`,
      };
}

export function signInPortFor(
  adapter: Ports["signIn"],
  inspect: ProgramsCapability["inspect"],
): ReturnType<typeof adapterFor<SignInPort>> {
  return adapter.kind === "per-run"
    ? { ok: true, port: adapter.make(inspect) }
    : adapterFor(adapter, "Sign-in");
}

export async function startStudio(
  ports: Ports,
  inspect: ProgramsCapability["inspect"],
  catalogue: Catalogue,
  request: Parameters<typeof admitJob>[2],
): Promise<
  | { readonly ok: true; readonly studio: StudioPort }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_SIGN_IN_NEEDED"
      | "DOMAIN_JOB_LIMIT_REACHED"
      | "DOMAIN_SOURCE_CHANGED"
      | "DOMAIN_SETTINGS_CHANGED"
      | "DOMAIN_JOB_NOT_LISTED"
      | "DOMAIN_JOB_NOT_RECORDED"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_STEP_FAILED"
    >
> {
  const signIn = signInPortFor(ports.signIn, inspect);
  if (!signIn.ok) return signIn;
  const studio = adapterFor(ports.studio, "Studio");
  if (!studio.ok) return studio;
  const refused = await signInRefusal(signIn.port);
  if (refused !== null) return refused;
  const looked = await stepResult(() =>
    admitJob(studio.port, catalogue, request),
  );
  if (!looked.ok) return looked;
  const admitted = looked.value;
  if (admitted.kind === "refused")
    return {
      ok: false,
      causeCode: admitted.causeCode,
      message: admitted.message,
    };
  return { ok: true, studio: studio.port };
}

type Ending = Extract<ChangeEnding, { readonly kind: "ended" }>["ending"];

type EndedShort = {
  readonly causeCode:
    | "DOMAIN_JOB_PENDING"
    | "DOMAIN_JOB_FAILED"
    | "DOMAIN_CHANGE_PARTIAL";
  readonly message: string;
};

function jobEndingMessage(ending: Ending, rerun: string): EndedShort {
  switch (ending.kind) {
    case "failed":
      return {
        causeCode: "DOMAIN_JOB_FAILED",
        message: `Studio Job ${ending.job.key.text} failed: ${messageText(ending.reason)}.`,
      };
    case "pending":
      return {
        causeCode: "DOMAIN_JOB_PENDING",
        message: `Studio Job ${ending.job.key.text} is still ${ending.job.state}; run ${rerun} to resume the wait.`,
      };
    case "completed":
      return {
        causeCode: "DOMAIN_CHANGE_PARTIAL",
        message: `Studio Job ${ending.job.key.text} completed, and a later step never started; run ${rerun} to finish it.`,
      };
    case "unconfirmed":
      return {
        causeCode: "DOMAIN_CHANGE_PARTIAL",
        message: `The change stopped before its last step; run ${rerun} to finish it.`,
      };
    default: {
      const unhandled: never = ending;
      return unhandled;
    }
  }
}

export function endingMessage(
  outcome: Parameters<typeof stateText>[0],
  result: ChangeEnding,
  rerun: string,
): EndedShort {
  const ended = endedShort(result, rerun);
  const state = stateText(outcome, ended.message);
  return { ...ended, message: `${state} ${ended.message}`.trimStart() };
}

function endedShort(result: ChangeEnding, rerun: string): EndedShort {
  switch (result.kind) {
    case "ended":
      return jobEndingMessage(result.ending, rerun);
    case "refused":
      return { causeCode: "DOMAIN_CHANGE_PARTIAL", message: result.message };
    case "threw":
      return {
        causeCode: "DOMAIN_CHANGE_PARTIAL",
        message: `The change stopped before its last step: ${result.reason}. To finish it, run ${rerun}.`,
      };
    case "not-run":
      return {
        causeCode: "DOMAIN_CHANGE_PARTIAL",
        message: `The change stopped before its first step; run ${rerun} to finish it.`,
      };
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

export function unchangedRefusal(
  result: ChangeEnding,
  nothing: string,
): {
  readonly causeCode:
    | Extract<ChangeEnding, { readonly kind: "refused" }>["causeCode"]
    | "DOMAIN_STEP_FAILED"
    | "DOMAIN_STATE_UNAVAILABLE";
  readonly message: string;
} {
  switch (result.kind) {
    case "refused":
      return { causeCode: result.causeCode, message: result.message };
    case "threw":
      return {
        causeCode: "DOMAIN_STEP_FAILED",
        message: `${nothing}: ${result.reason}.`,
      };
    case "ended":
    case "not-run":
      return { causeCode: "DOMAIN_STATE_UNAVAILABLE", message: `${nothing}.` };
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

function repairOf(refusal: { readonly repairAction?: string }): string {
  return refusal.repairAction === undefined ? "" : ` ${refusal.repairAction}`;
}

export function coordinationCause(refusal: Refusal): {
  readonly causeCode:
    | "DOMAIN_CHANGE_HELD"
    | "DOMAIN_RUN_UNRESOLVED"
    | "DOMAIN_STATE_UNAVAILABLE";
  readonly message: string;
} {
  switch (refusal.kind) {
    case "held-lock":
      return {
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `Change ${refusal.operationId} holds a lock this command needs. Wait for it to end, then run this command again.`,
      };
    case "busy":
      return {
        causeCode: "DOMAIN_CHANGE_HELD",
        message:
          "Another command holds a lock this command needs for a moment. Wait a moment, then run this command again.",
      };
    case "unresolved-case": {
      const programs = (refusal.notStarted ?? []).map(
        ({ effect, program, code }) =>
          ` Program ${program} could not start for ${effect} (${code}).`,
      );
      return {
        causeCode: "DOMAIN_RUN_UNRESOLVED",
        message: `Change ${refusal.operationId} never finished, and this command cannot resume it.${programs.join("")}${repairOf(refusal)}`,
      };
    }
    case "unavailable": {
      const detail = refusal.detail === undefined ? "" : ` (${refusal.detail})`;
      return {
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        message: `The state folder cannot take a change: ${refusal.reason}${detail}.${repairOf(refusal)}`,
      };
    }
    case "denied":
    case "approval-lost":
    case "approval-unavailable":
      return {
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        message: `The kernel answered ${refusal.kind}, and this command asks for no approval. Report it as a fault in agent-content-studio.`,
      };
    default: {
      const unhandled: never = refusal;
      return unhandled;
    }
  }
}
