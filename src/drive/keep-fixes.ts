import type {
  Fix,
  FixEnding,
  KeepSetupCheck,
  ProgramEnding,
  StartProgram,
} from "../doctor/rules.ts";
import { setupCommand, timeoutText } from "../doctor/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import type { LocalSignIn } from "../shared/local-sign-in.ts";
import { fieldOf } from "../settings/rules.ts";
import { decodeDrive, parseDrive } from "./rules.ts";
import { accountStatusOf, signInFlags } from "./sign-ins.ts";

type FixTools = {
  readonly account: SettingRead;
  readonly folderUnset: boolean;
  readonly folderState: (account: string) => {
    readonly asked: () => boolean;
    readonly ask: () => "claimed" | "taken" | "failed";
    readonly saved: () => void;
  };
  readonly client: Uint8Array | undefined;
  readonly start: StartProgram;
  readonly signIn: LocalSignIn;
  readonly signInMilliseconds: number;
  readonly clientChosen: boolean;
};

type Change = Parameters<Fix["run"]>[0];

const quiet = ["--json", "--no-input"];
const limits = { timeoutMilliseconds: 60_000 };
const folderName = "Agent Content Studio Keep";
const again = `run ${setupCommand} again`;
const approvedWords = [
  "saving the refresh token failed",
  "fetch authorized email",
];
const googleSignIn = "https://accounts.google.com/";

function forPerson(
  said: string,
  signIns: "go-on" | "stop" = "go-on",
): FixEnding {
  return { kind: "person", said, signIns };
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

function foldersIn(ran: ProgramEnding) {
  if (ran.kind !== "exited" || ran.truncated) return undefined;
  const answer = decodeDrive(ran);
  if (answer.kind !== "answered") return undefined;
  const parsed = parseDrive(answer.json);
  return parsed.ok ? parsed.value : undefined;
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
    const status = accountStatusOf(
      jsonFrom(
        await start(
          change,
          ["--account", account, "auth", "status", ...quiet],
          limits,
        ),
      ),
    );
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
    if (ran.kind === "unconfirmed") return ran;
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
  if (ran.kind === "unconfirmed") return ran;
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
  if (ran.kind === "unconfirmed") return ran;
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

function folderFix(owner: SettingRead, tools: FixTools): Fix {
  const { start } = tools;
  return fixFor(
    owner,
    { program: "gog drive mkdir", person: false },
    async (account, change) => {
      const state = tools.folderState(account);
      const save = (value: string): FixEnding => ({
        kind: "setting",
        setting: "keep-folder",
        value,
        saved: state.saved,
      });
      const drive = async (args: readonly string[]) =>
        foldersIn(
          await start(
            change,
            ["--account", account, "drive", ...args, ...quiet],
            limits,
          ),
        );
      const found = await drive([
        "search",
        `name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and 'me' in owners and trashed = false`,
        "--raw-query",
        "--no-all-drives",
        "--max",
        "10",
      ]);
      if (found === undefined)
        return forPerson(
          `Setup could not look in Drive for a Keep folder it made before, so it made none. Check that this Mac is online, then ${again}.`,
        );
      const [first, second] = found;
      if (second !== undefined)
        return forPerson(
          `Drive has more than one folder named ${folderName}, so Setup chose none. Put the ID of the right one in the keep-folder Setting, then ${again}.`,
        );
      if (first !== undefined) return save(first.id);
      if (state.asked())
        return forPerson(
          `Setup asked Drive for this folder before and got no clear answer, and Drive lists none now, so Setup made no second one. Drive may list it later, it may have been deleted, or another Google client may have made it. Look in Drive for a folder named ${folderName}. If it is there, put its ID in the keep-folder Setting. If it is not, run gog --account <keep-account> drive mkdir "${folderName}". Then ${again}.`,
        );
      const claim = state.ask();
      if (claim === "taken")
        return forPerson(
          `Another Setup is asking Drive for the Keep folder now, so this one made none. Wait for it to finish, then ${again}.`,
        );
      if (claim === "failed")
        return forPerson(
          `Setup could not write in its state folder that it asks Drive for a Keep folder, so it made none. Check that folder, then ${again}.`,
        );
      const [made] = (await drive(["mkdir", folderName])) ?? [];
      return made === undefined
        ? {
            kind: "unconfirmed",
            cause: `Drive did not confirm the new Keep folder. The next run looks for it and never makes a second one: ${again}.`,
          }
        : save(made.id);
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
