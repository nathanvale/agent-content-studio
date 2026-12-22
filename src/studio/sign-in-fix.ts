import type { Fix, FixEnding, StartProgram } from "../doctor/rules.ts";
import { setupCommand, timeoutText } from "../doctor/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import { otherAccountRepair, profileAccountIn } from "./sign-in-text.ts";

type FixTools = {
  readonly account: SettingRead;
  readonly start: StartProgram;
  readonly now: () => number;
  readonly limitMilliseconds: number;
};

const localMilliseconds = 10_000;
const signIn = ["login"];
const program = "nlm login";

function forPerson(said: string): FixEnding {
  return { kind: "person", said, signIns: "go-on" };
}

function unconfirmed(cause: string): FixEnding {
  return { kind: "unconfirmed", cause };
}

const unreadableProfile = forPerson(
  `nlm did not say which account its default NotebookLM profile holds, so Setup started no sign-in that could replace it. Look with nlm login profile list and nlm doctor, then run ${setupCommand} again.`,
);

export function studioSignInFix(tools: FixTools): Fix {
  const { account, start, now, limitMilliseconds } = tools;

  async function savedByAnother(
    change: Parameters<Fix["run"]>[0],
    wanted: string,
  ): Promise<FixEnding | undefined> {
    const limits = { timeoutMilliseconds: localMilliseconds };
    const named = await start(
      change,
      ["config", "get", "auth.default_profile"],
      limits,
    );
    if ("cause" in named) return unconfirmed(named.cause);
    if (named.kind !== "exited" || named.truncated || named.exitCode !== 0)
      return unreadableProfile;
    const listed = await start(change, ["login", "profile", "list"], limits);
    if ("cause" in listed) return unconfirmed(listed.cause);
    if (listed.kind !== "exited" || listed.truncated || listed.exitCode !== 0)
      return unreadableProfile;
    const saved = profileAccountIn(listed.stdout, named.stdout.trim());
    switch (saved.kind) {
      case "none":
        return undefined;
      case "unreadable":
        return unreadableProfile;
      case "unknown-account":
        return forPerson(
          `nlm's default NotebookLM profile holds a saved sign-in whose account nlm does not name, so Setup started no sign-in that could replace it. ${otherAccountRepair}.`,
        );
      case "account":
        return saved.account.toLowerCase() === wanted.toLowerCase()
          ? undefined
          : forPerson(
              `nlm's default NotebookLM profile holds the sign-in of a different account, so Setup started no sign-in that would replace it. ${otherAccountRepair}.`,
            );
      default: {
        const unhandled: never = saved;
        return unhandled;
      }
    }
  }

  return {
    program,
    person: true,
    async run(change) {
      if (!account.ok) return forPerson(`${account.cause}. ${account.repair}.`);
      const saved = await savedByAnother(change, account.value);
      if (saved !== undefined) return saved;
      const ends = now() + limitMilliseconds;
      for (let left = limitMilliseconds; left > 0; left = ends - now()) {
        const ran = await start(change, signIn, { timeoutMilliseconds: left });
        if ("cause" in ran) return unconfirmed(ran.cause);
        if (ran.kind === "timed-out") break;
        if (ran.exitCode === 0) return { kind: "ended", exitCode: 0, said: "" };
        if (!ran.stdout.includes("Login timeout"))
          return forPerson(
            `${program} exited ${String(ran.exitCode)} and reported no sign-in. Run ${program} yourself to see why, then run ${setupCommand} again.`,
          );
      }
      return {
        kind: "person",
        said: `Nobody finished the NotebookLM sign-in within ${timeoutText(limitMilliseconds)}, so Setup stopped. nlm ends each sign-in after 5 minutes and has no setting to wait longer, so Setup started it again while its own time lasted. When the person is at the screen, run ${setupCommand} again.`,
        signIns: "stop",
      };
    },
  };
}
