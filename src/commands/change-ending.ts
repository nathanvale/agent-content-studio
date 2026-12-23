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

const urlQuery = /(:\/\/[^\s?#"<>`]*)[?#][^\s"<>`]*/g;

export function messageText(text: string): string {
  return removeAccounts(text.replaceAll(urlQuery, "$1")).replace(/[\s.]+$/, "");
}

export function causeFrom(error: unknown): EndingCause {
  const text = error instanceof Error ? error.message : String(error);
  return { kind: "threw", reason: messageText(text) };
}

type Stored = { readonly storageFailure?: string };

export function stateText(outcome: Stored, message: string): string {
  if (outcome.storageFailure === undefined) return "";
  const reason = messageText(outcome.storageFailure);
  const cause = message.includes(reason)
    ? ""
    : ` This command could not write its record of the change (${reason}).`;
  return `${cause} Check that your user can write in its state folder and that the disk has room.`;
}

export function unknownText(
  outcome: Stored & {
    readonly proof: {
      readonly effects: { readonly uncertain: readonly string[] };
    };
  },
  result: ChangeEnding,
  rerun: string,
): string {
  const reason = result.kind === "threw" ? `: ${result.reason}` : "";
  const resume = outcome.proof.effects.uncertain.includes("job.start")
    ? `A Studio Job may already exist, and running again starts another one when the Studio does not list it. Look in the Studio first, then run ${rerun}.`
    : `To resume it, run ${rerun}.`;
  return `is not confirmed${reason}.${stateText(outcome, reason)} ${resume}`;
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
