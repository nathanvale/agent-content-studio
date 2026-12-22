import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ProgramsCapability, RecordedEffect } from "agent-cli-kernel";
import type { Parsed } from "../settings/rules.ts";
import type {
  Adapter,
  KeepPort,
  Ports,
  SignInPort,
  StudioPort,
} from "../shared/ports.ts";
import { decideSignIn } from "../studio/rules.ts";
import type { JobEnding } from "../studio/rules.ts";
import { admitJob } from "./studio-job.ts";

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
        message: `The ${port} Port has no Adapter in this release: the ${adapter.module} module arrives in a later release.`,
      };
    default: {
      const unhandled: never = adapter;
      return unhandled;
    }
  }
}

type KeepEffect = {
  current:
    | RecordedEffect<"job.start" | "keep.copy" | "record.final">
    | undefined;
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
  programs: Pick<ProgramsCapability, "inspect" | "domain">,
  effect: KeepEffect,
):
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED"> {
  switch (adapter.kind) {
    case "per-run":
      return keepFrom(
        adapter.make({
          inspect: programs.inspect,
          write: (request) =>
            effect.current === undefined
              ? Promise.reject(
                  new Error(
                    "The Keep Port writes to Drive only inside the keep.copy effect.",
                  ),
                )
              : programs.domain(effect.current).start(request),
        }),
      );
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

export async function keepFor(
  adapter: Ports["keep"],
  programs: Pick<ProgramsCapability, "inspect" | "domain">,
  effect: KeepEffect,
): Promise<
  | { readonly ok: true; readonly port: KeepPort }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED">
> {
  const resolved = resolveKeepAdapter(adapter, programs, effect);
  if (!resolved.ok) return resolved;
  const readiness = await resolved.port.ready();
  return readiness.kind === "ready"
    ? { ok: true, port: resolved.port }
    : {
        ok: false,
        causeCode: "DOMAIN_KEEP_REFUSED",
        message: `${readiness.cause}. ${readiness.repair}`,
      };
}

async function signInRefusal(
  port: SignInPort,
): Promise<CauseRefused<"DOMAIN_SIGN_IN_NEEDED"> | null> {
  const proved = decideSignIn(await port.check());
  return proved.ok
    ? null
    : {
        ok: false,
        causeCode: "DOMAIN_SIGN_IN_NEEDED",
        message: `${proved.cause}. ${proved.repair}`,
      };
}

export async function startStudio(
  ports: Ports,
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
    >
> {
  const signIn = adapterFor(ports.signIn, "Sign-in");
  if (!signIn.ok) return signIn;
  const studio = adapterFor(ports.studio, "Studio");
  if (!studio.ok) return studio;
  const refused = await signInRefusal(signIn.port);
  if (refused !== null) return refused;
  const admitted = await admitJob(studio.port, catalogue, request);
  if (admitted.kind === "refused")
    return {
      ok: false,
      causeCode: admitted.causeCode,
      message: admitted.message,
    };
  return { ok: true, studio: studio.port };
}

export function endingMessage(
  ending: JobEnding | undefined,
  rerun: string,
): {
  readonly causeCode:
    | "DOMAIN_JOB_PENDING"
    | "DOMAIN_JOB_FAILED"
    | "DOMAIN_CHANGE_PARTIAL";
  readonly message: string;
} {
  switch (ending?.kind) {
    case "failed":
      return {
        causeCode: "DOMAIN_JOB_FAILED",
        message: `Studio Job ${ending.job.key.text} failed: ${ending.reason}`,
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
    case "refused":
      return { causeCode: "DOMAIN_CHANGE_PARTIAL", message: ending.message };
    case "unconfirmed":
    case undefined:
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

export function coordinationCause(
  kind: string,
): "DOMAIN_CHANGE_HELD" | "DOMAIN_RUN_UNRESOLVED" | "DOMAIN_STATE_UNAVAILABLE" {
  if (kind === "held-lock") return "DOMAIN_CHANGE_HELD";
  if (kind === "unresolved-case") return "DOMAIN_RUN_UNRESOLVED";
  return "DOMAIN_STATE_UNAVAILABLE";
}
