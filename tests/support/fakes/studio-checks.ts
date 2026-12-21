import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fieldOf } from "../../../src/settings/rules.ts";

type HandMade = {
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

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

const outputs = ["sign-in-0.20.3.json", "sign-in-start-0.20.3.json"].map(
  (file) =>
    fieldOf(
      JSON.parse(readFileSync(join(studioFixtures, file), "utf8")),
      "outputs",
    ),
);

export function studioSignInOutput(name: SignInOutput | StartOutput): HandMade {
  const raw = outputs
    .map((each) => fieldOf(each, name))
    .find((each) => each !== undefined);
  const [args, exitCode, stdout, stderr] = [
    "args",
    "exitCode",
    "stdout",
    "stderr",
  ].map((key) => fieldOf(raw, key));
  if (
    !Array.isArray(args) ||
    (typeof exitCode !== "number" && exitCode !== null) ||
    typeof stdout !== "string" ||
    typeof stderr !== "string"
  )
    throw new Error(
      `The hand-made ${name} output has no args, exitCode, stdout and stderr.`,
    );
  const listed: readonly unknown[] = args;
  return {
    args: listed.map((arg) => String(arg)),
    exitCode,
    stdout,
    stderr,
  };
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
  ): Promise<Omit<HandMade, "args">> => {
    this.calls.push({ args: [...args], timeoutMilliseconds });
    const { args: recorded, ...output } = studioSignInOutput(this.output);
    if (JSON.stringify(args) !== JSON.stringify(recorded))
      return Promise.reject(
        new Error(
          `The hand-made nlm has no ${this.output} output for ${args.join(" ")}; its fixture answers only ${recorded.join(" ")}.`,
        ),
      );
    return Promise.resolve(output);
  };
}
