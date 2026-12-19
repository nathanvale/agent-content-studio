import { decideJobStart } from "../artifact/rules.ts";
import type {
  Adapter,
  Job,
  Ports,
  SignInPort,
  StudioPort,
} from "../shared/ports.ts";
import type { JobEnding } from "./studio-job.ts";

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

async function signedIn(
  signIn: SignInPort,
): Promise<{ readonly ok: true } | CauseRefused<"DOMAIN_SIGN_IN_NEEDED">> {
  const state = await signIn.check();
  switch (state.kind) {
    case "signed-in":
      return { ok: true };
    case "expired":
      return {
        ok: false,
        causeCode: "DOMAIN_SIGN_IN_NEEDED",
        message: "The Studio Account's sign-in expired. Sign in again.",
      };
    case "signed-out":
      return {
        ok: false,
        causeCode: "DOMAIN_SIGN_IN_NEEDED",
        message: "No Studio Account is signed in. Sign in first.",
      };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

type StudioStart =
  | {
      readonly ok: true;
      readonly studio: StudioPort;
      readonly existing: Job | undefined;
    }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_SIGN_IN_NEEDED"
      | "DOMAIN_JOB_LIMIT_REACHED"
    >;

export async function startStudio(
  ports: Ports,
  requestKey: string,
): Promise<StudioStart> {
  const signIn = adapterFor(ports.signIn, "Sign-in");
  if (!signIn.ok) return signIn;
  const studio = adapterFor(ports.studio, "Studio");
  if (!studio.ok) return studio;
  const proved = await signedIn(signIn.port);
  if (!proved.ok) return proved;
  const existing = await studio.port.findJob(requestKey);
  const active = existing ? [] : await studio.port.activeJobs();
  const decision = decideJobStart({
    existing: existing !== undefined,
    active: active.length,
    limit: studio.port.capabilities.concurrentJobLimit,
  });
  if (decision.kind === "refuse")
    return {
      ok: false,
      causeCode: "DOMAIN_JOB_LIMIT_REACHED",
      message: `${decision.cause}. ${decision.repair}`,
    };
  return { ok: true, studio: studio.port, existing };
}

export function endingMessage(ending: JobEnding | undefined): {
  readonly causeCode: "DOMAIN_JOB_PENDING" | "DOMAIN_JOB_FAILED";
  readonly message: string;
} {
  if (ending?.kind === "failed")
    return {
      causeCode: "DOMAIN_JOB_FAILED",
      message: `Studio Job ${ending.job.id.text} failed: ${ending.reason}`,
    };
  return {
    causeCode: "DOMAIN_JOB_PENDING",
    message:
      ending?.kind === "pending"
        ? `Studio Job ${ending.job.id.text} is still ${ending.job.state}; run the same command again to resume the wait.`
        : "The change stopped before its last step.",
  };
}

export function coordinationCause(
  kind: string,
): "DOMAIN_RUN_HELD" | "DOMAIN_RUN_UNRESOLVED" | "DOMAIN_STATE_UNAVAILABLE" {
  if (kind === "held-lock") return "DOMAIN_RUN_HELD";
  if (kind === "unresolved-case") return "DOMAIN_RUN_UNRESOLVED";
  return "DOMAIN_STATE_UNAVAILABLE";
}
