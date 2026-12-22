import { join } from "node:path";
import type { ProgramExit } from "../../../src/doctor/rules.ts";
import { programExitOf, programOutputs } from "./program-text.ts";
import type { HandMade } from "./program-text.ts";

export type SignInOutput =
  | "signed-in"
  | "no-account-line"
  | "next-line-account"
  | "folded-account"
  | "coloured-account"
  | "expired"
  | "rejected-session"
  | "redirected-session"
  | "signed-out"
  | "no-profile"
  | "offline"
  | "crashed"
  | "timeout";

export type StartOutput =
  | "default-profile"
  | "profiles-none"
  | "profiles-same-account"
  | "profiles-other-account"
  | "profiles-folded-account"
  | "profiles-unknown-account"
  | "profiles-invalid"
  | "profiles-crashed"
  | "sign-in-done"
  | "sign-in-timeout"
  | "sign-in-refused";

const studioFixtures = join(import.meta.dir, "../../fixtures/studio-checks");

export const studioAccount = "studio@example.com";
export const otherAccount = "someone-else@example.com";
export const nextLineAccount =
  "studio.with-a-long-name.with-a-long-name.for-a-made-up-account@example.com";
export const foldedAccount =
  "studio.with-a-very-long-local-part.with-a-very-long-local-part.for-a-made-up-account@example.com";
export const colouredAccount = "42@example.com";

const outputOf = programOutputs(
  ["sign-in-0.20.3.json", "sign-in-start-0.20.3.json"].map((file) =>
    join(studioFixtures, file),
  ),
);

export function studioSignInOutput(name: SignInOutput | StartOutput): HandMade {
  return outputOf(name);
}

type Call = {
  readonly args: readonly string[];
  readonly timeoutMilliseconds: number;
};

export class HandMadeStudioCheck {
  readonly calls: Call[] = [];
  private readonly output: SignInOutput;

  constructor(output: SignInOutput = "signed-in") {
    this.output = output;
  }

  readonly nlm = (
    args: readonly string[],
    timeoutMilliseconds: number,
  ): Promise<ProgramExit> => {
    this.calls.push({ args: [...args], timeoutMilliseconds });
    const output = studioSignInOutput(this.output);
    if (JSON.stringify(args) !== JSON.stringify(output.args))
      return Promise.reject(
        new Error(
          `The hand-made nlm has no ${this.output} output for ${args.join(" ")}; its fixture answers only ${output.args.join(" ")}.`,
        ),
      );
    return Promise.resolve(programExitOf(output));
  };
}
