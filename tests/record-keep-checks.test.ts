import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordKeepChecks } from "../scripts/record-keep-checks.ts";
import { fieldOf } from "../src/settings/rules.ts";

const { cases, scrubbed, leaksIn } = recordKeepChecks;

const realAccount = "Someone.Real@made-up-mail.test";
const realFolder = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456";

const fixtureFolder = join(import.meta.dir, "fixtures/keep-checks/gog-0.48.1");

describe("scripts/record-keep-checks.ts", () => {
  test("runs only read-only gog commands, each with --no-input and --json, as the drive Keep Adapter sends them", () => {
    const argvs = cases({ account: realAccount, folder: realFolder }).map(
      ({ args }) => args,
    );
    expect({
      commands: [
        ...new Set(
          argvs.map((args) =>
            args.filter((arg) => /^[a-z]+$/.test(arg)).join(" "),
          ),
        ),
      ],
      quiet: argvs.every(
        (args) => args.includes("--no-input") && args.includes("--json"),
      ),
    }).toEqual({
      commands: [
        "auth status",
        "auth credentials list",
        "auth list",
        "drive get",
      ],
      quiet: true,
    });
  });

  test("scrubs the account, the folder, other accounts, private paths, long IDs, people and the folder name", () => {
    const clean = scrubbed(
      {
        args: ["--account", realAccount, "drive", "get", realFolder],
        exitCode: 0,
        stdout: JSON.stringify({
          file: {
            id: realFolder,
            name: "Someone's Keep",
            parents: ["0BxYzWvUtSrQpOnMlKjIhGfEdCbA9876"],
          },
          accounts: [
            {
              email: realAccount.toLowerCase(),
              subject: "112233445566778899001",
              client: "someone-client",
            },
            { email: "work.person@made-up-work.test" },
          ],
          credentials_path: [
            "",
            "Users",
            "someone",
            "gogcli",
            "credentials.json",
          ].join("/"),
          token: "ya29.made",
        }),
        stderr:
          "request 9ZyXwVuTsRqPoNmLkJiHgFeDcBa87654 failed for service_account_configured\n",
      },
      { account: realAccount, folder: realFolder },
    );
    const text = JSON.stringify(clean);
    expect({
      args: clean.args,
      leaks: leaksIn(text),
      kept: [
        "keep@example.com",
        "other@example.com",
        "made-up-keep-folder-01",
        "/made-up/",
        "made-up keep folder",
        "made-up-subject-",
        "made-up-client",
      ].filter((made) => !text.includes(made)),
      gone: [
        "someone",
        "Someone",
        "112233445566778899001",
        "9ZyXwVuTsRqPoNmLkJiHgFeDcBa87654",
        "ya29.",
      ].filter((real) => text.includes(real)),
    }).toEqual({
      args: [
        "--account",
        "keep@example.com",
        "drive",
        "get",
        "made-up-keep-folder-01",
      ],
      leaks: [],
      kept: [],
      gone: [],
    });
  });

  test("names a leak that the scrub missed, so the recorder writes nothing", () => {
    expect(
      leaksIn(
        `someone@made-up-mail.test /Users/someone 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456 ya29.`,
      ),
    ).toEqual([
      "email someone@made-up-mail.test",
      "long ID 1AbCdEfGhIjKlMnOpQrStUvWxYz0123456",
      "private path /Users/someone",
      "token prefix ya29.",
    ]);
  });

  test("every Keep check fixture case says whether it was recorded or hand-made, and none leaks", () => {
    const outputs = readdirSync(fixtureFolder).flatMap((file) => {
      const each = fieldOf(
        JSON.parse(readFileSync(join(fixtureFolder, file), "utf8")),
        "outputs",
      );
      return typeof each === "object" && each !== null
        ? Object.entries(each)
        : [];
    });
    expect(
      outputs.flatMap(([name, output]) => [
        ...(fieldOf(output, "recorded") === true ||
        fieldOf(output, "handMade") === true
          ? []
          : [`${name} is neither recorded nor handMade`]),
        ...leaksIn(JSON.stringify(output)).map((leak) => `${name}: ${leak}`),
      ]),
    ).toEqual([]);
  });
});
