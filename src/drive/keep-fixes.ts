import type {
  Fix,
  FixEnding,
  KeepSetupCheck,
  ProgramEnding,
  StartProgram,
} from "../doctor/rules.ts";
import { setupCommand, timeoutText } from "../doctor/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import { removeKeepAccount } from "../shared/account-text.ts";
import type { LocalSignIn } from "../shared/local-sign-in.ts";
import { fieldOf } from "../settings/rules.ts";
import { decodeDrive, refusalField, parseDrive } from "./rules.ts";
import { accountStatusOf, signInFlags, signInText } from "./sign-ins.ts";

export type FolderState = {
  readonly file: string;
  readonly asked: () =>
    | { readonly kind: "asked" | "not-asked" }
    | { readonly kind: "unreadable"; readonly cause: string };
  readonly ask: () => "claimed" | "taken" | "failed" | "left-behind";
  readonly release: () =>
    | { readonly kind: "released" }
    | { readonly kind: "stuck"; readonly cause: string };
};

type FixTools = {
  readonly account: SettingRead;
  readonly folderUnset: boolean;
  readonly folderState: (account: string) => FolderState;
  readonly client: Uint8Array | undefined;
  readonly start: StartProgram;
  readonly signIn: LocalSignIn;
  readonly signInMilliseconds: number;
  readonly clientChosen: boolean;
};

type Change = Parameters<Fix["run"]>[0];

const quiet = ["--json", "--no-input"];
const limits = { timeoutMilliseconds: 60_000 };
const folderName = "Content Studio";
const again = `run ${setupCommand} again`;
const approvedWords = [
  "saving the refresh token failed",
  "fetch authorized email",
];
const googleSignIn = "https://accounts.google.com/";
const makeByHand = `Drive can list a new folder late, so wait a few minutes, then look in Drive for a folder named ${folderName}. If it is there, put its ID in the keep-folder Setting. If it is not, run gog --account <keep-account> drive mkdir "${folderName}". Then ${again}.`;
const gogExits = { usage: 2, signedOut: 4, denied: 6, noClient: 10 } as const;
const noStoredSignIn = /^(?:No auth for drive |Secret not found in keyring )/;

function forPerson(
  said: string,
  signIns: "go-on" | "stop" = "go-on",
): FixEnding {
  return { kind: "person", said, signIns };
}

function unconfirmed(cause: string): FixEnding {
  return { kind: "unconfirmed", cause };
}

function jsonFrom(ran: ProgramEnding): unknown {
  if (ran.kind !== "exited" || ran.truncated || ran.exitCode !== 0)
    return undefined;
  try {
    return JSON.parse(ran.stdout);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

type GogAnswer = ReturnType<typeof decodeDrive>;
type Unanswered = Exclude<GogAnswer, { readonly kind: "answered" }>;
type Unconfirmed = Extract<ProgramEnding, { readonly kind: "unconfirmed" }>;

type DriveAnswer =
  | {
      readonly kind: "folders";
      readonly ids: readonly string[];
    }
  | {
      readonly kind: "not-sent" | "refused" | "unclear";
      readonly cause: string;
      readonly repair: string;
    }
  | Unconfirmed;

const otherRepair =
  "Repair what that names, check that this Mac is online, and look with gog auth doctor.";

function driveRepair(answer: Unanswered, denied: boolean): string {
  switch (answer.kind) {
    case "signed-out":
      return answer.reason === "no-credentials"
        ? `Hand gog its Google client again: run ${setupCommand} --google-client <the client file>.`
        : signInText;
    case "rate-limited":
      return "Wait a few minutes and check that this Mac is online.";
    case "refused":
      return denied
        ? "If the Drive API is off, turn it on at https://console.cloud.google.com/apis/library/drive.googleapis.com in the Google Cloud project of this Google client. If it is on, check that the keep-account Setting's account may make folders in Drive."
        : otherRepair;
    case "missing":
    case "not-started":
    case "not-installed":
      return otherRepair;
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function refusalKind(
  exitCode: number | null,
  stdout: string,
  cause: string,
): "not-sent" | "refused" | "unclear" {
  switch (exitCode) {
    case gogExits.usage:
      return refusalField(stdout, "code") === gogExits.usage
        ? "not-sent"
        : "unclear";
    case gogExits.noClient:
      return "not-sent";
    case gogExits.signedOut:
      return noStoredSignIn.test(cause) ? "not-sent" : "refused";
    case gogExits.denied:
      return "refused";
    case null:
    default:
      return "unclear";
  }
}

function driveAnswer(ran: ProgramEnding, account: string): DriveAnswer {
  if (ran.kind === "unconfirmed") return ran;
  const hide = (text: string) => removeKeepAccount(text, account);
  if (ran.kind === "not-started")
    return {
      kind: "not-sent",
      cause: `${hide(ran.cause).replace(/\.$/, "")}.`,
      repair: ran.repair,
    };
  const cutShort = ran.kind === "exited" && ran.truncated;
  const exitCode = ran.kind === "exited" && !cutShort ? ran.exitCode : null;
  const answer = decodeDrive(
    cutShort ? { ...ran, kind: "cut-short" } : ran,
    hide,
  );
  if (answer.kind === "answered") {
    const parsed = parseDrive(answer.json);
    return parsed.ok
      ? { kind: "folders", ids: parsed.value.map(({ id }) => id) }
      : { kind: "unclear", cause: `${parsed.cause}.`, repair: parsed.repair };
  }
  const cause = "cause" in answer ? answer.cause : "gog is not installed";
  return {
    kind: refusalKind(exitCode, ran.kind === "exited" ? ran.stdout : "", cause),
    cause: `${cause}.`,
    repair: driveRepair(answer, exitCode === gogExits.denied),
  };
}

function fixFor(
  account: SettingRead,
  fix: Pick<Fix, "program" | "person">,
  run: (account: string, change: Change) => Promise<FixEnding>,
): Fix {
  return {
    ...fix,
    run: async (change) =>
      account.ok
        ? await run(account.value, change)
        : forPerson(`${account.cause}. ${account.repair}.`),
  };
}

function clientFix(
  owner: SettingRead,
  bytes: Uint8Array,
  start: StartProgram,
): Fix {
  const program = "gog auth credentials set";
  return fixFor(owner, { program, person: false }, async (account, change) => {
    const asked = await start(
      change,
      ["--account", account, "auth", "status", ...quiet],
      limits,
    );
    if ("cause" in asked) return unconfirmed(asked.cause);
    const status = accountStatusOf(jsonFrom(asked));
    if (status === undefined)
      return forPerson(
        `gog did not say which Google client it uses, so Setup handed it no client file. Look with gog auth status, then ${again}.`,
      );
    if (status.clientExists) return { kind: "ended", exitCode: 0, said: "" };
    const ran = await start(
      change,
      ["auth", "credentials", "set", "-", "--client", status.client, ...quiet],
      { ...limits, input: bytes },
    );
    if ("cause" in ran) return unconfirmed(ran.cause);
    return ran.kind === "exited"
      ? {
          kind: "ended",
          exitCode: ran.exitCode,
          said: "gog did not take the Google client file.",
        }
      : {
          kind: "unconfirmed",
          cause: `${program} did not finish within ${timeoutText(limits.timeoutMilliseconds)}.`,
        };
  });
}

function localEnding(ran: ProgramEnding, limitMilliseconds: number): FixEnding {
  if ("cause" in ran) return unconfirmed(ran.cause);
  if (ran.kind === "exited" && ran.exitCode === 0)
    return { kind: "ended", exitCode: 0, said: "" };
  const printed = ran.kind === "exited" ? `${ran.stdout}\n${ran.stderr}` : "";
  if (ran.kind === "timed-out" || printed.includes("authorization canceled"))
    return forPerson(
      `Nobody finished the Google sign-in within ${timeoutText(limitMilliseconds)}, so Setup stopped it. When the person is at the screen, ${again}.`,
      "stop",
    );
  if (printed.includes("authorized as "))
    return forPerson(
      `The browser signed in to a different account, so gog saved nothing. Choose the keep-account Setting's account when you ${again}.`,
    );
  if (approvedWords.some((words) => printed.includes(words)))
    return forPerson(
      `The person approved the Google sign-in, but gog could not save it. Run gog auth doctor to see why, then ${again} to sign in once more.`,
    );
  return forPerson(
    `gog auth add exited ${String(ran.exitCode)} and reported no sign-in. To try once more, ${again}.`,
  );
}

function remoteEnding(ran: ProgramEnding, cause: string): FixEnding {
  if ("cause" in ran) return unconfirmed(ran.cause);
  const answer = jsonFrom(ran);
  const address = fieldOf(answer, "auth_url");
  if (typeof address !== "string" || !address.startsWith(googleSignIn))
    return forPerson(
      `gog gave no Google sign-in address, and this Mac's screen cannot be used (${cause}). Look with gog auth status, then ${again}.`,
    );
  const limit =
    fieldOf(answer, "state_reused") === false
      ? "from now"
      : "from when it first made that address, in an earlier run, so less may be left";
  return forPerson(
    `This Mac's screen cannot be used (${cause}), so the person signs in from any browser. gog takes the sign-in for 10 minutes ${limit}; after that, ${again} for a new address. First open ${address} and sign in as the keep-account Setting's account. The browser then ends on an address that starts with http://127.0.0.1 and does not load: copy it. Then run gog auth add <keep-account> ${signInFlags.join(" ")} --remote --step 2 --auth-url '<the copied address>' and ${again}.`,
    "stop",
  );
}

function signInFix(owner: SettingRead, tools: FixTools): Fix {
  const { start, signIn, signInMilliseconds } = tools;
  return fixFor(
    owner,
    {
      program: signIn.ok ? "gog auth add" : "gog auth add --remote",
      person: true,
    },
    async (account, change) => {
      const add = ["auth", "add", account, ...signInFlags];
      if (!signIn.ok)
        return remoteEnding(
          await start(
            change,
            [...add, "--remote", "--step", "1", ...quiet],
            limits,
          ),
          signIn.cause,
        );
      const timeout = `${String(signInMilliseconds)}ms`;
      return localEnding(
        await start(change, [...add, "--timeout", timeout, ...quiet], {
          timeoutMilliseconds: signInMilliseconds,
        }),
        signInMilliseconds,
      );
    },
  );
}

function stuckText(state: FolderState, cause: string): string {
  return `Setup could not remove ${state.file} from its state folder (${cause}). Delete that file, or`;
}

function claimRefusal(state: FolderState): FixEnding | undefined {
  const asked = state.asked();
  if (asked.kind === "unreadable")
    return forPerson(
      `Setup could not read ${state.file} in its state folder (${asked.cause}), so it cannot tell whether it asked Drive for this folder before, and it made none. Give your user read permission on that file and folder, then ${again}.`,
    );
  if (asked.kind === "asked")
    return forPerson(
      `Setup asked Drive for this folder before, Drive did not confirm it, and Drive lists none now, so Setup made no second one. It may have been deleted, or another Google client may have made it. ${makeByHand}`,
    );
  const claim = state.ask();
  switch (claim) {
    case "claimed":
      return undefined;
    case "taken":
      return forPerson(
        `Another Setup is asking Drive for the Keep folder now, so this one made none. Wait for it to finish, then ${again}.`,
      );
    case "failed":
      return forPerson(
        `Setup could not write in its state folder that it asks Drive for a Keep folder, so it made none. Check that folder, then ${again}.`,
      );
    case "left-behind":
      return forPerson(
        `Setup could not confirm ${state.file} in its state folder, or remove it. It asked Drive for nothing. Check that folder, delete that file, then ${again}.`,
      );
    default: {
      const unhandled: never = claim;
      return unhandled;
    }
  }
}

function madeEnding(made: DriveAnswer, state: FolderState): FixEnding {
  const unsure = "Drive did not confirm the new Keep folder.";
  const lookAgain = `${again}: it looks for that folder and never makes a second one.`;
  switch (made.kind) {
    case "folders": {
      const [id] = made.ids;
      return id === undefined
        ? unconfirmed(`${unsure} To look, ${lookAgain}`)
        : folderSetting(id, state);
    }
    case "not-sent": {
      const released = state.release();
      const blocked =
        released.kind === "stuck"
          ? ` ${stuckText(state, released.cause)} the next run makes no folder.`
          : "";
      return forPerson(
        `Setup asked Drive for no Keep folder. ${made.cause} ${made.repair}${blocked} Then ${again}.`,
      );
    }
    case "refused":
      return unconfirmed(
        `gog could not make the new Keep folder. ${made.cause} ${made.repair} gog can send a request twice, so the folder may exist all the same, and Setup does not ask again. Do that repair first. ${makeByHand}`,
      );
    case "unclear":
      return unconfirmed(
        `${unsure} ${made.cause} ${made.repair} Then ${lookAgain}`,
      );
    case "unconfirmed":
      return unconfirmed(`${unsure} ${made.cause} To look, ${lookAgain}`);
    default: {
      const unhandled: never = made;
      return unhandled;
    }
  }
}

function folderSetting(value: string, state: FolderState): FixEnding {
  return {
    kind: "setting",
    setting: "keep-folder",
    value,
    saved: () => {
      const released = state.release();
      return released.kind === "released"
        ? released
        : {
            kind: "stuck",
            said: `Setup saved the keep-folder Setting. ${stuckText(state, released.cause)} a later run that needs a new folder makes none.`,
          };
    },
  };
}

function folderFix(owner: SettingRead, tools: FixTools): Fix {
  return fixFor(
    owner,
    { program: "gog drive mkdir", person: false },
    async (account, change) => {
      const state = tools.folderState(account);
      const drive = async (args: readonly string[]) =>
        driveAnswer(
          await tools.start(
            change,
            ["--account", account, "drive", ...args, ...quiet],
            limits,
          ),
          account,
        );
      const found = await drive([
        "search",
        `name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and 'me' in owners and trashed = false`,
        "--raw-query",
        "--no-all-drives",
        "--max",
        "10",
      ]);
      if (found.kind === "unconfirmed") return found;
      if (found.kind !== "folders")
        return forPerson(
          `Setup could not look in Drive for a Keep folder it made before, so it made none. ${found.cause} ${found.repair} Then ${again}.`,
        );
      const [first, second] = found.ids;
      if (second !== undefined)
        return forPerson(
          `Drive has more than one folder named ${folderName}, so Setup chose none. Put the ID of the right one in the keep-folder Setting, then ${again}.`,
        );
      if (first !== undefined) return folderSetting(first, state);
      return (
        claimRefusal(state) ??
        madeEnding(await drive(["mkdir", folderName]), state)
      );
    },
  );
}

export function keepFixes(tools: FixTools): {
  readonly [I in KeepSetupCheck]?: Fix;
} {
  const { account, folderUnset, client, start } = tools;
  return {
    ...(client === undefined
      ? {}
      : { "keep.client.present": clientFix(account, client, start) }),
    ...(tools.clientChosen
      ? {}
      : { "keep.account.signed-in": signInFix(account, tools) }),
    ...(folderUnset ? { "keep.folder.ready": folderFix(account, tools) } : {}),
  };
}
