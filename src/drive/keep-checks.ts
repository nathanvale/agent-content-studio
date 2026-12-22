import {
  doctorCommand,
  setupCommand,
  unknownCause,
  unknownFind,
  unknownReport,
} from "../doctor/rules.ts";
import type { CheckReport, FoundProgramExit } from "../doctor/rules.ts";
import { keepChecks } from "../keep/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import { decodeDrive, parseDrive } from "./rules.ts";
import {
  accountSignInFrom,
  accountStatusOf,
  signInForDrive,
  signInText,
  signInFlags,
  signInFromSetup,
  signInsOf,
} from "./sign-ins.ts";

type CheckTools = {
  readonly account: SettingRead;
  readonly folder: SettingRead;
  readonly gog: (
    args: readonly string[],
    timeoutMilliseconds: number,
  ) => Promise<FoundProgramExit>;
  readonly now: () => number;
  readonly timeoutMilliseconds: number;
  readonly clientGiven?: boolean;
  readonly clientChosen?: boolean;
  readonly fixes?: Parameters<typeof keepChecks>[1];
};

type GogRan = Extract<FoundProgramExit, { readonly kind: "exited" }>;

type GogAnswered =
  | { readonly kind: "ran"; readonly exit: GogRan }
  | { readonly kind: "unknown"; readonly report: CheckReport };

type GogJson =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "unknown"; readonly report: CheckReport };

const localMilliseconds = 10_000;
const testingSignInMilliseconds = 7 * 24 * 60 * 60 * 1000;
const quiet = ["--json", "--no-input"];
const clientRepair = `Create a Desktop OAuth client in Google Cloud and download its JSON file, then run ${setupCommand} --google-client <the client file>`;
const signInRepair = `Sign gog in as the keep-account Setting's account: run ${setupCommand}`;
const widerSignInRepair = `Signing in again replaces this sign-in and narrows it to the services and scopes you name, so Setup leaves it to you: gog auth list --json shows what it covers now. To keep that access, run gog auth add <keep-account> with those same services and scopes, drive among them. To limit gog to the files this tool makes, run gog auth add <keep-account> ${signInFlags.join(" ")}. Then run ${setupCommand}`;
const clientChosenRepair = `Run unset GOG_CLIENT, then run ${setupCommand}`;
const clientChosenCause =
  "GOG_CLIENT is set, and gog saves the client of a sign-in made with it as the one it uses for this account everywhere.";
const driveAccessRepair = `Give gog Drive access again. ${signInText} Then run ${setupCommand}`;
const otherFolderRepair = `Correct the keep-folder Setting in the user Settings file, or remove it from there so Setup makes a new folder, then run ${setupCommand}`;

function waitFor(cause: string): CheckReport {
  return {
    status: "unknown",
    cause,
    repair: {
      applicability: "wait",
      action: `Wait a minute and check that this Mac is online, then run ${doctorCommand}`,
    },
  };
}

function settingFix(
  setting: Extract<SettingRead, { readonly ok: false }>,
): CheckReport {
  return {
    status: "fail",
    cause: setting.cause,
    repair: { applicability: setting.applicability, action: setting.repair },
  };
}

function setupFix(cause: string, action: string): CheckReport {
  return { status: "fail", cause, repair: { applicability: "setup", action } };
}

function personFix(cause: string, action: string): CheckReport {
  return { status: "fail", cause, repair: { applicability: "person", action } };
}

function pass(cause: string): CheckReport {
  return { status: "pass", cause, repair: null };
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").trim().replace(/\.$/, "");
}

function secondsOf(milliseconds: number): string {
  return `${String(milliseconds / 1000)}-second`;
}

function moment(milliseconds: number): string {
  return new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const clientReady = pass(
  "gog has the Google client that the keep-account Setting's account uses.",
);

const noGog = () =>
  personFix(
    "gog is not on PATH, so the Keep Port cannot reach Drive.",
    `Install gog, then run ${setupCommand}`,
  );

const unreadableSignIns = (what: string) =>
  unknownReport(`${what} printed a sign-in list the Keep Port cannot read.`);

export function driveKeepChecks(tools: CheckTools) {
  const { account, folder, gog, timeoutMilliseconds } = tools;
  const masks = [
    [account, "<keep-account>"],
    [folder, "<keep-folder>"],
  ] as const;
  const hidden = (text: string) =>
    removeAccounts(
      masks.reduce(
        (masked, [setting, stand]) =>
          setting.ok
            ? masked.replaceAll(new RegExp(escaped(setting.value), "gi"), stand)
            : masked,
        text,
      ),
    );

  async function ran(
    args: readonly string[],
    what: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<GogAnswered> {
    if (signal.aborted)
      return {
        kind: "unknown",
        report: waitFor(`The run stopped before ${what} started.`),
      };
    const exit = await gog(args, limit);
    if (exit.kind === "exited") return { kind: "ran", exit };
    if (exit.kind === "not-found") return { kind: "unknown", report: noGog() };
    const cause = hidden(
      `${unknownCause(exit, {
        program: "gog",
        command: what,
        reader: "the Keep Port",
        timeLimit: `${secondsOf(limit)} time limit`,
      })}.`,
    );
    if (exit.kind === "could-not-tell")
      return { kind: "unknown", report: unknownFind(cause, "gog") };
    return {
      kind: "unknown",
      report: exit.kind === "timed-out" ? waitFor(cause) : unknownReport(cause),
    };
  }

  async function jsonFrom(
    args: readonly string[],
    what: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<GogJson> {
    const answered = await ran(args, what, limit, signal);
    if (answered.kind === "unknown") return answered;
    const { exit } = answered;
    if (exit.exitCode !== 0)
      return {
        kind: "unknown",
        report: waitFor(
          `${what} exited ${String(exit.exitCode)}: ${hidden(firstLine(exit.stderr))}`,
        ),
      };
    try {
      return { kind: "json", value: JSON.parse(exit.stdout) };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return {
        kind: "unknown",
        report: unknownReport(`${what} printed output that is not JSON.`),
      };
    }
  }

  const signInNeeded = (cause: string) =>
    tools.clientChosen === true
      ? personFix(`${cause} ${clientChosenCause}`, clientChosenRepair)
      : setupFix(cause, signInRepair);

  const noClient = (tools.clientGiven === true ? setupFix : personFix)(
    "gog has no Google client (an OAuth client ID JSON file) for the keep-account Setting's account.",
    clientRepair,
  );

  async function anyClientPresent(signal: AbortSignal): Promise<CheckReport> {
    const listed = await jsonFrom(
      ["auth", "credentials", "list", ...quiet],
      "gog auth credentials list",
      localMilliseconds,
      signal,
    );
    if (listed.kind === "unknown") return listed.report;
    const clients = fieldOf(listed.value, "clients");
    if (!Array.isArray(clients))
      return unknownReport(
        "gog auth credentials list printed a client list the Keep Port cannot read.",
      );
    return clients.length === 0 ? noClient : clientReady;
  }

  async function accountStatus(email: string, signal: AbortSignal) {
    const what = "gog auth status";
    const answered = await jsonFrom(
      ["--account", email, "auth", "status", ...quiet],
      what,
      localMilliseconds,
      signal,
    );
    if (answered.kind === "unknown") return answered;
    const status = accountStatusOf(answered.value);
    return status === undefined
      ? {
          kind: "unknown" as const,
          report: unknownReport(
            `${what} did not say which Google client the keep-account Setting's account uses, or whether gog has it.`,
          ),
        }
      : { kind: "status" as const, status };
  }

  async function signInOf(
    email: string,
    args: readonly string[],
    limit: number,
    signal: AbortSignal,
  ) {
    const answered = await accountStatus(email, signal);
    if (answered.kind === "unknown") return answered;
    const { status } = answered;
    if (!status.clientExists)
      return { kind: "unknown" as const, report: noClient };
    const what = `gog ${args.slice(0, 3).join(" ")}`;
    const listed = await jsonFrom([...args, ...quiet], what, limit, signal);
    if (listed.kind === "unknown") return listed;
    const signIns = signInsOf(listed.value);
    return signIns === undefined
      ? { kind: "unknown" as const, report: unreadableSignIns(what) }
      : {
          total: signIns.length,
          ...accountSignInFrom(signIns, email, status),
        };
  }

  async function clientPresent(signal: AbortSignal): Promise<CheckReport> {
    if (!account.ok) return await anyClientPresent(signal);
    const found = await signInOf(
      account.value,
      ["auth", "list"],
      localMilliseconds,
      signal,
    );
    if (found.kind === "unknown") return found.report;
    if (found.kind !== "ready") return clientReady;
    const { createdAt } = found.signIn;
    if (createdAt === undefined)
      return unknownReport(
        "gog auth list gave no readable created_at for the keep-account Setting's sign-in, so a Testing client's deadline cannot be told.",
      );
    const deadline = createdAt + testingSignInMilliseconds;
    if (deadline <= tools.now()) return clientReady;
    return {
      status: "warn",
      cause: `The keep-account Setting's account signed in to gog at ${moment(createdAt)}; if the Google client is still in Testing, Google ends that sign-in at ${moment(deadline)}.`,
      repair: {
        applicability: "person",
        action: `If the Google client is still in Testing, move it to In production in Google Cloud before ${moment(deadline)}, then run ${doctorCommand}`,
      },
    };
  }

  async function accountSignedIn(signal: AbortSignal): Promise<CheckReport> {
    if (!account.ok) return settingFix(account);
    const found = await signInOf(
      account.value,
      [
        "auth",
        "list",
        "--check",
        "--timeout",
        `${String(timeoutMilliseconds)}ms`,
      ],
      timeoutMilliseconds,
      signal,
    );
    if (found.kind === "unknown") return found.report;
    if (found.kind === "other-client")
      return signInNeeded(
        "The keep-account Setting's account is signed in to gog only under a Google client that gog does not use for it, so Drive calls would not use that sign-in.",
      );
    if (found.kind === "none")
      return signInNeeded(
        found.total === 0
          ? "No account is signed in to gog."
          : `A different account is signed in to gog: the keep-account Setting's account is not one of its ${String(found.total)} signed-in accounts.`,
      );
    const { signIn } = found;
    if (!signInForDrive(signIn))
      return personFix(
        "The keep-account Setting's gog sign-in has no Drive access.",
        widerSignInRepair,
      );
    if (signIn.valid === undefined)
      return unknownReport(
        "gog auth list --check did not say whether Google accepts the keep-account Setting's sign-in.",
      );
    if (signIn.valid && signIn.services.length === 0)
      return unknownReport(
        "gog recorded no services for the keep-account Setting's sign-in, so the Keep Port cannot tell whether it covers Drive. gog auth list --json shows what gog recorded.",
      );
    if (signIn.valid)
      return pass(
        "The keep-account Setting's account is signed in to gog, and Google accepts its sign-in.",
      );
    const error = hidden(firstLine(signIn.error));
    if (error.includes("invalid_grant")) {
      const cause = `Google refused the keep-account Setting's sign-in as expired or revoked (a Google client in Testing ends sign-ins after 7 days): ${error}`;
      return signInFromSetup(signIn)
        ? signInNeeded(cause)
        : personFix(cause, widerSignInRepair);
    }
    return waitFor(
      `gog could not check the keep-account Setting's sign-in: ${error}`,
    );
  }

  async function folderReady(signal: AbortSignal): Promise<CheckReport> {
    if (!folder.ok) return settingFix(folder);
    if (!account.ok) return settingFix(account);
    const answered = await ran(
      [
        "--account",
        account.value,
        "drive",
        "get",
        folder.value,
        "--fields",
        "id,name,mimeType,capabilities/canAddChildren",
        ...quiet,
      ],
      "gog drive get",
      timeoutMilliseconds,
      signal,
    );
    if (answered.kind === "unknown") return answered.report;
    const answer = decodeDrive(answered.exit);
    switch (answer.kind) {
      case "answered": {
        const parsed = parseDrive(answer.json);
        if (!parsed.ok) return unknownReport(hidden(parsed.cause));
        const [item] = parsed.value;
        if (item?.folder !== true)
          return personFix(
            "The keep-folder Setting names a Drive item that is not a folder.",
            otherFolderRepair,
          );
        switch (item.writeAccess) {
          case "writable":
            return pass(
              "The keep-folder Setting names a Drive folder that the keep-account Setting's account can write to.",
            );
          case "read-only":
            return personFix(
              "The keep-folder Setting names a Drive folder that the keep-account Setting's account can only read.",
              `Ask the folder's owner to give the keep-account Setting's account edit access, or clear the keep-folder Setting so Setup makes a new folder, then run ${setupCommand}`,
            );
          case "not-asked":
          case "unreadable":
            return unknownReport(
              "gog answered with keep-folder capabilities that the Keep Port cannot read.",
            );
          default: {
            const unhandled: never = item.writeAccess;
            return unhandled;
          }
        }
      }
      case "missing":
        return personFix(
          `Drive has no folder with the keep-folder Setting's ID that this Google client can see (${hidden(answer.cause)}).`,
          otherFolderRepair,
        );
      case "signed-out":
        return personFix(
          `gog is not signed in to Drive for the keep-account Setting's account (${hidden(answer.cause)}).`,
          driveAccessRepair,
        );
      case "rate-limited":
        return waitFor(
          `Drive rate limited the keep-folder check (${hidden(answer.cause)}).`,
        );
      case "not-installed":
        return noGog();
      case "not-started":
      case "refused":
        return waitFor(
          `The keep-folder check could not reach Drive (${hidden(answer.cause)}).`,
        );
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
  }

  return keepChecks(
    {
      "keep.client.present": clientPresent,
      "keep.account.signed-in": accountSignedIn,
      "keep.folder.ready": folderReady,
    },
    tools.fixes,
  );
}
