import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fieldOf } from "../../../src/settings/rules.ts";

type HandMade = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type Client = "auth-status" | "auth-status-no-client";
type SignIns = "auth-list" | "auth-list-new-sign-in";
type Account =
  | "auth-list-check"
  | "auth-list-check-other-account"
  | "auth-list-check-expired"
  | "auth-list-check-offline"
  | "timeout";
type Folder =
  | "drive-get-folder"
  | "drive-get-folder-read-only"
  | "drive-get-missing"
  | "drive-get-rate-limited"
  | "drive-get-denied"
  | "drive-get-offline"
  | "timeout";

type Script = {
  readonly client?: Client;
  readonly signIns?: SignIns;
  readonly account?: Account;
  readonly folder?: Folder;
};

type OutputName = Client | SignIns | Account | Folder;

export const handMadeFixture = join(
  import.meta.dir,
  "../../fixtures/keep-checks/gog-0.48.1.json",
);

export const keepAccount = "keep@example.com";
export const keepFolder = "made-up-keep-folder-01";

function handMadeOf(raw: unknown, name: string): HandMade {
  const [exitCode, stdout, stderr] = ["exitCode", "stdout", "stderr"].map(
    (key) => fieldOf(raw, key),
  );
  if (
    (typeof exitCode !== "number" && exitCode !== null) ||
    typeof stdout !== "string" ||
    typeof stderr !== "string"
  )
    throw new Error(
      `The hand-made ${name} output has no exitCode, stdout and stderr.`,
    );
  return { exitCode, stdout, stderr };
}

const outputs = fieldOf(
  JSON.parse(readFileSync(handMadeFixture, "utf8")),
  "outputs",
);

function output(name: OutputName): HandMade {
  return handMadeOf(fieldOf(outputs, name), name);
}

type GogCall = {
  readonly args: readonly string[];
  readonly timeoutMilliseconds: number;
};

export class HandMadeGog {
  readonly calls: GogCall[] = [];
  private readonly script: Required<Script>;

  constructor(script: Script = {}) {
    this.script = {
      client: "auth-status",
      signIns: "auth-list",
      account: "auth-list-check",
      folder: "drive-get-folder",
      ...script,
    };
  }

  readonly gog = (
    args: readonly string[],
    timeoutMilliseconds: number,
  ): Promise<HandMade> => {
    this.calls.push({ args: [...args], timeoutMilliseconds });
    const words = args.filter((arg) => !arg.startsWith("-"));
    const said = (...expected: string[]) =>
      expected.every((word) => words.includes(word));
    if (said("auth", "status"))
      return Promise.resolve(output(this.script.client));
    if (said("auth", "list") && args.includes("--check"))
      return Promise.resolve(output(this.script.account));
    if (said("auth", "list"))
      return Promise.resolve(output(this.script.signIns));
    if (said("drive", "get"))
      return Promise.resolve(output(this.script.folder));
    return Promise.reject(
      new Error(`The hand-made gog has no output for ${args.join(" ")}.`),
    );
  };
}
