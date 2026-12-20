import { doctorCommand, setupCommand } from "../doctor/rules.ts";
import type { CheckReport } from "../doctor/rules.ts";
import { keepChecks } from "../keep/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import type { Parsed } from "../settings/rules.ts";
import { decodeDrive, parseDrive } from "./rules.ts";

type GogExit = Parameters<typeof decodeDrive>[0];

type CheckTools = {
  readonly account: Parsed<string>;
  readonly folder: Parsed<string>;
  readonly gog:
    | ((
        args: readonly string[],
        timeoutMilliseconds: number,
      ) => Promise<GogExit>)
    | null;
  readonly now: () => number;
  readonly timeoutMilliseconds: number;
};

type GogJson =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "unknown"; readonly report: CheckReport };

const localMilliseconds = 10_000;
const testingSignInMilliseconds = 7 * 24 * 60 * 60 * 1000;
const quiet = ["--json", "--no-input"];
const clientRepair = `Create a Desktop OAuth client in Google Cloud and download its JSON file, then run ${setupCommand} --google-client <the client file>`;
const signInRepair = `Sign gog in as the keep-account Setting's account: run ${setupCommand}`;
const makeFolderRepair = `Let Setup make a Keep folder and save its ID in the keep-folder Setting: run ${setupCommand}`;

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

export function driveKeepChecks(tools: CheckTools) {
  const { account, folder, gog, timeoutMilliseconds } = tools;
  const hidden = (text: string) => {
    const unnamed = account.ok
      ? text.replaceAll(account.value, "<keep-account>")
      : text;
    return folder.ok
      ? unnamed.replaceAll(folder.value, "<keep-folder>")
      : unnamed;
  };

  async function jsonFrom(
    args: readonly string[],
    what: string,
    limit: number,
  ): Promise<GogJson> {
    if (gog === null)
      return {
        kind: "unknown",
        report: personFix(
          "gog is not on PATH, so the Keep Port cannot reach Drive.",
          `Install gog, then run ${setupCommand}`,
        ),
      };
    const exit = await gog(args, limit);
    if ("notStarted" in exit)
      return {
        kind: "unknown",
        report: waitFor(`gog did not start: ${hidden(exit.notStarted)}`),
      };
    if (exit.exitCode === null)
      return {
        kind: "unknown",
        report: waitFor(
          `${what} did not finish within its ${secondsOf(limit)} time limit, or wrote more output than the Keep Port reads.`,
        ),
      };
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
        report: waitFor(`${what} printed output that is not JSON.`),
      };
    }
  }

  function signInsOf(listed: unknown): readonly unknown[] {
    const accounts = fieldOf(listed, "accounts");
    return Array.isArray(accounts) ? accounts : [];
  }

  function isKeepAccount(entry: unknown): boolean {
    const email = fieldOf(entry, "email");
    return (
      account.ok &&
      typeof email === "string" &&
      email.toLowerCase() === account.value.toLowerCase()
    );
  }

  async function clientPresent(): Promise<CheckReport> {
    const chosen = account.ok ? ["--account", account.value] : [];
    const status = await jsonFrom(
      [...chosen, "auth", "status", ...quiet],
      "gog auth status",
      localMilliseconds,
    );
    if (status.kind === "unknown") return status.report;
    if (
      fieldOf(fieldOf(status.value, "account"), "credentials_exists") !== true
    )
      return personFix(
        "gog has no Google client (an OAuth client ID JSON file) for the keep-account Setting's account.",
        clientRepair,
      );
    const listed = await jsonFrom(
      ["auth", "list", ...quiet],
      "gog auth list",
      localMilliseconds,
    );
    if (listed.kind === "unknown") return listed.report;
    const signedIn = Date.parse(
      String(
        fieldOf(signInsOf(listed.value).find(isKeepAccount), "created_at"),
      ),
    );
    const deadline = signedIn + testingSignInMilliseconds;
    if (Number.isNaN(signedIn) || deadline <= tools.now())
      return pass(
        "gog has the Google client that the keep-account Setting's account uses.",
      );
    return {
      status: "warn",
      cause: `The keep-account Setting's account signed in to gog at ${moment(signedIn)}; if the Google client is still in Testing, Google ends that sign-in at ${moment(deadline)}.`,
      repair: {
        applicability: "person",
        action: `If the Google client is still in Testing, move it to In production in Google Cloud before ${moment(deadline)}, then run ${doctorCommand}`,
      },
    };
  }

  async function accountSignedIn(): Promise<CheckReport> {
    if (!account.ok)
      return setupFix(
        account.cause,
        `Set the keep-account Setting to the Google account that owns the keep-folder: run ${setupCommand}`,
      );
    const checked = await jsonFrom(
      [
        "auth",
        "list",
        "--check",
        "--timeout",
        `${String(timeoutMilliseconds)}ms`,
        ...quiet,
      ],
      "gog auth list --check",
      timeoutMilliseconds,
    );
    if (checked.kind === "unknown") return checked.report;
    const signIns = signInsOf(checked.value);
    const entry = signIns.find(isKeepAccount);
    if (entry === undefined)
      return setupFix(
        signIns.length === 0
          ? "No account is signed in to gog."
          : `A different account is signed in to gog: the keep-account Setting's account is not one of its ${String(signIns.length)} signed-in accounts.`,
        signInRepair,
      );
    if (fieldOf(entry, "valid") === true)
      return pass(
        "The keep-account Setting's account is signed in to gog, and Google accepts its sign-in.",
      );
    const said = fieldOf(entry, "error");
    const error = hidden(firstLine(typeof said === "string" ? said : ""));
    if (error.includes("invalid_grant"))
      return setupFix(
        `Google refused the keep-account Setting's sign-in as expired or revoked (a Google client in Testing ends sign-ins after 7 days): ${error}`,
        signInRepair,
      );
    return waitFor(
      `gog could not check the keep-account Setting's sign-in: ${error}`,
    );
  }

  async function folderReady(): Promise<CheckReport> {
    if (!folder.ok) return setupFix(folder.cause, makeFolderRepair);
    if (!account.ok) return setupFix(account.cause, signInRepair);
    if (gog === null)
      return personFix(
        "gog is not on PATH, so the Keep Port cannot reach Drive.",
        `Install gog, then run ${setupCommand}`,
      );
    const exit = await gog(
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
      timeoutMilliseconds,
    );
    if (!("notStarted" in exit) && exit.exitCode === null)
      return waitFor(
        `gog drive get did not finish within its ${secondsOf(timeoutMilliseconds)} time limit, or wrote more output than the Keep Port reads.`,
      );
    const answer = decodeDrive(exit);
    switch (answer.kind) {
      case "answered": {
        const parsed = parseDrive(answer.json);
        if (!parsed.ok) return waitFor(hidden(parsed.cause));
        const [item] = parsed.value;
        if (item?.folder !== true)
          return setupFix(
            "The keep-folder Setting names a Drive item that is not a folder.",
            makeFolderRepair,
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
            return waitFor(
              "gog answered with keep-folder capabilities that the Keep Port cannot read.",
            );
          default: {
            const unhandled: never = item.writeAccess;
            return unhandled;
          }
        }
      }
      case "missing":
        return setupFix(
          `Drive has no folder with the keep-folder Setting's ID (${hidden(answer.cause)}).`,
          makeFolderRepair,
        );
      case "signed-out":
        return setupFix(
          `gog is not signed in to Drive for the keep-account Setting's account (${hidden(answer.cause)}).`,
          signInRepair,
        );
      case "rate-limited":
        return waitFor(
          `Drive rate limited the keep-folder check (${hidden(answer.cause)}).`,
        );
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

  return keepChecks({
    "keep.client.present": clientPresent,
    "keep.account.signed-in": accountSignedIn,
    "keep.folder.ready": folderReady,
  });
}
