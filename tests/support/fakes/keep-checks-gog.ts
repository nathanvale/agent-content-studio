import { readdirSync } from "node:fs";
import { join } from "node:path";
import { programOutputs } from "./program-text.ts";
import type { HandMade } from "./program-text.ts";

type GogExit = Omit<HandMade, "args"> | { readonly notStarted: string };

type Client =
  | "auth-status"
  | "auth-status-no-client"
  | "auth-status-not-json"
  | "auth-status-work-client"
  | "auth-status-home-client"
  | "auth-status-service-account"
  | "auth-status-no-client-name"
  | "auth-status-no-credential-field"
  | "auth-status-no-preferred-field"
  | "auth-credentials-list";
type SignIns =
  | "auth-list"
  | "auth-list-new-sign-in"
  | "auth-list-no-created-at"
  | "auth-list-two-clients";
type Account =
  | "auth-list-check"
  | "auth-list-check-other-account"
  | "auth-list-check-expired"
  | "auth-list-check-offline"
  | "auth-list-check-accounts-not-a-list"
  | "auth-list-check-timeout"
  | "auth-list-check-two-clients"
  | "auth-list-check-gmail-only"
  | "auth-list-check-expired-with-gmail"
  | "auth-list-check-unnamed-client"
  | "auth-list-check-service-account"
  | "auth-list-check-expired-full-drive"
  | "auth-list-check-expired-no-scopes"
  | "auth-list-check-expired-no-services"
  | "auth-list-check-expired-drive-and-more"
  | "auth-list-check-no-services"
  | "auth-list-check-no-valid"
  | "auth-list-check-no-auth";
type Folder =
  | "drive-get-folder"
  | "drive-get-folder-read-only"
  | "drive-get-not-folder"
  | "drive-get-capabilities-unreadable"
  | "drive-get-missing"
  | "drive-get-signed-out"
  | "drive-get-rate-limited"
  | "drive-get-denied"
  | "drive-get-offline"
  | "drive-get-timeout";

type Script = {
  readonly client?: Client | "not-started";
  readonly signIns?: SignIns;
  readonly account?: Account | "not-started";
  readonly folder?: Folder | "not-started";
};

const fixtureFolder = join(
  import.meta.dir,
  "../../fixtures/keep-checks/gog-0.48.1",
);

export const keepAccount = "keep@example.com";
export const keepFolder = "made-up-keep-folder-01";

const recordedTimeout = "10000ms";

export const keepCheckOutput = programOutputs(
  readdirSync(fixtureFolder).map((file) => join(fixtureFolder, file)),
);

const notStartedArgs = {
  client: "auth-status",
  account: "auth-list-check",
  folder: "drive-get-folder",
} as const;

type GogCall = {
  readonly args: readonly string[];
  readonly timeoutMilliseconds: number;
};

export class HandMadeGog {
  readonly calls: GogCall[] = [];
  private readonly answers: readonly {
    readonly args: readonly string[];
    readonly exit: GogExit;
  }[];

  constructor(
    script: Script = {},
    options: { readonly timeoutMilliseconds?: number } = {},
  ) {
    const timeout = `${String(options.timeoutMilliseconds ?? 10_000)}ms`;
    const chosen = {
      client: "auth-status",
      signIns: "auth-list",
      account: "auth-list-check",
      folder: "drive-get-folder",
      ...script,
    } as const;
    this.answers = (["client", "signIns", "account", "folder"] as const).map(
      (role) => {
        const name = chosen[role];
        if (name === "not-started") {
          const like = notStartedArgs[role === "signIns" ? "client" : role];
          return {
            args: keepCheckOutput(like).args,
            exit: { notStarted: "ENOENT: made-up gog did not start" },
          };
        }
        const { args, ...exit } = keepCheckOutput(name);
        return {
          args: args.map((arg) => (arg === recordedTimeout ? timeout : arg)),
          exit,
        };
      },
    );
  }

  readonly gog = (
    args: readonly string[],
    timeoutMilliseconds: number,
  ): Promise<GogExit> => {
    this.calls.push({ args: [...args], timeoutMilliseconds });
    const answer = this.answers.find(
      (each) =>
        each.args.length === args.length &&
        each.args.every((arg, at) => arg === args[at]),
    );
    return answer === undefined
      ? Promise.reject(
          new Error(
            `The hand-made gog has no output for the argv ${JSON.stringify(args)}.`,
          ),
        )
      : Promise.resolve(answer.exit);
  };
}

export const noFolderState = () => ({
  asked: () => false,
  ask: () => false,
  saved: () => undefined,
});
