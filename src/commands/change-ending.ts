import { removeAccounts } from "../shared/account-text.ts";
import type { JobEnding } from "../studio/rules.ts";

export type NotRun = { readonly kind: "not-run" };

export type EndingCause = { readonly kind: "threw"; readonly reason: string };

type JobRefused = Extract<JobEnding, { readonly kind: "refused" }>;

export type ChangeEnding =
  | NotRun
  | EndingCause
  | {
      readonly kind: "refused";
      readonly causeCode:
        | JobRefused["causeCode"]
        | "DOMAIN_ARTIFACT_NOT_PREVIEW";
      readonly message: string;
    }
  | {
      readonly kind: "ended";
      readonly ending: Exclude<JobEnding, JobRefused>;
    };

export function causeFrom(error: unknown): EndingCause {
  const text = error instanceof Error ? error.message : String(error);
  return {
    kind: "threw",
    reason: removeAccounts(text).replace(/[\s.]+$/, ""),
  };
}

export function causeOf(result: ChangeEnding): string {
  return result.kind === "threw" ? `: ${result.reason}` : "";
}

export function keepEnding<T>(threw: (error: unknown) => T): {
  readonly run: (work: () => Promise<T>) => Promise<void>;
  readonly result: () => T | NotRun;
} {
  const kept: { result: T | NotRun } = { result: { kind: "not-run" } };
  return {
    run: async (work) => {
      try {
        kept.result = await work();
      } catch (error) {
        kept.result = threw(error);
        throw error;
      }
    },
    result: () => kept.result,
  };
}

type ReadBack =
  | { readonly kind: "confirmed" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "threw"; readonly error: unknown };

export async function completedFrom<T>(
  record: (readBack: (made: T) => Promise<boolean>) => Promise<T>,
  readBack: (made: T) => Promise<boolean>,
): Promise<
  | { readonly kind: "confirmed"; readonly value: T }
  | { readonly kind: "unconfirmed" }
> {
  const seen: { last: ReadBack } = { last: { kind: "unconfirmed" } };
  const value = await record(async (made) => {
    try {
      const present = await readBack(made);
      seen.last = { kind: present ? "confirmed" : "unconfirmed" };
      return present;
    } catch (error) {
      seen.last = { kind: "threw", error };
      throw error;
    }
  });
  if (seen.last.kind === "threw") throw seen.last.error;
  return seen.last.kind === "confirmed"
    ? { kind: "confirmed", value }
    : { kind: "unconfirmed" };
}
