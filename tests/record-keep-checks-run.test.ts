import { describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { recordKeepChecks } from "../scripts/record-keep-checks.ts";
import { fieldOf } from "../src/settings/rules.ts";
import { testFolder } from "./support/test-folder.ts";

const { record, leakProblems, cases } = recordKeepChecks;

const madeUpAccount = "Someone.Real@made-up-mail.test";
const madeUpFolder = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
const fixtureFolder = join(import.meta.dir, "fixtures/keep-checks/gog-0.48.1");

type Place = {
  readonly env: NodeJS.ProcessEnv;
  readonly fixtures: string;
  readonly gog: string;
  readonly said: string[];
};

function madeUpHost(options: {
  readonly settings: boolean;
  readonly missingExit?: number;
}): Place {
  const root = testFolder("record-keep-checks-");
  const state = join(root, "state");
  mkdirSync(join(state, "agent-content-studio"), { recursive: true });
  if (options.settings)
    writeFileSync(
      join(state, "agent-content-studio", "settings.json"),
      JSON.stringify({
        "keep-account": madeUpAccount,
        "keep-folder": madeUpFolder,
      }),
    );
  const fixtures = join(root, "fixtures");
  cpSync(fixtureFolder, fixtures, { recursive: true });
  const say = (name: string, text: string) => {
    writeFileSync(join(root, name), text);
    return `cat "${join(root, name)}"`;
  };
  const folder = JSON.stringify({
    file: {
      capabilities: { canAddChildren: true },
      id: madeUpFolder,
      mimeType: "application/vnd.google-apps.folder",
      name: "Someone's Keep",
    },
  });
  const gog = join(root, "gog");
  writeFileSync(
    gog,
    [
      "#!/bin/sh",
      'case "$*" in',
      '  "--version") echo "v0.48.1 (made-up 2026-11-16T05:55:59Z)" ;;',
      `  *"auth status"*) ${say("status", JSON.stringify({ account: { credentials_exists: true, credentials_path: ["", "Users", "someone", "credentials.json"].join("/"), email: madeUpAccount } }))} ;;`,
      `  *"credentials list"*) ${say("clients", JSON.stringify({ clients: [{ client: "default", default: true }] }))} ;;`,
      `  *"--check"*) ${say(
        "check",
        JSON.stringify({
          accounts: [
            {
              email: madeUpAccount.toLowerCase(),
              subject: "112233445566778899001",
              valid: true,
            },
            { email: "work.person@made-up-work.test", valid: true },
          ],
        }),
      )} ;;`,
      `  *"auth list"*) ${say("list", JSON.stringify({ accounts: [{ email: madeUpAccount.toLowerCase(), created_at: "2026-11-02T09:00:00Z" }] }))} ;;`,
      `  *"other@example.com"*) echo '{"error":{"class":"auth_required","code":4,"message":"No auth for drive other@example.com"}}'; exit 4 ;;`,
      `  *"made-up-keep-folder-01"*) echo '{"error":{"class":"not_found","code":5,"message":"File not found: made-up-keep-folder-01."}}'; exit ${String(options.missingExit ?? 5)} ;;`,
      `  *"drive get"*) ${say("folder", folder)} ;;`,
      "  *) exit 64 ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    env: { PATH: process.env.PATH, XDG_STATE_HOME: state },
    fixtures,
    gog,
    said: [],
  };
}

function run(place: Place, gog: string | null = place.gog) {
  return () =>
    record({
      env: place.env,
      gog,
      fixtures: place.fixtures,
      say: (text) => place.said.push(text),
    });
}

describe("recording the Keep checks' gog outputs, with a made-up gog and made-up Settings", () => {
  test("writes each recorded case, scrubbed and marked recorded, and keeps the hand-made cases", () => {
    const place = madeUpHost({ settings: true });
    const returned = run(place)();
    const written = readdirSync(place.fixtures)
      .map((file) => readFileSync(join(place.fixtures, file), "utf8"))
      .join("\n");
    const outputs = readdirSync(place.fixtures).flatMap((file) => {
      const each = fieldOf(
        JSON.parse(readFileSync(join(place.fixtures, file), "utf8")),
        "outputs",
      );
      return typeof each === "object" && each !== null
        ? Object.entries(each)
        : [];
    });
    expect({
      returned,
      said: place.said.length,
      recorded: outputs
        .filter(([, output]) => fieldOf(output, "recorded") === true)
        .map(([name]) => name)
        .sort(),
      handMadeKept: outputs.some(
        ([name, output]) =>
          name === "drive-get-timeout" && fieldOf(output, "handMade") === true,
      ),
      leaked: [madeUpAccount, madeUpFolder, "Someone", "someone"].filter(
        (value) => written.includes(value),
      ),
    }).toEqual({
      returned: 0,
      said: 1,
      recorded: [
        "auth-credentials-list",
        "auth-list",
        "auth-list-check",
        "auth-status",
        "drive-get-folder",
        "drive-get-missing",
        "drive-get-other-account",
      ],
      handMadeKept: true,
      leaked: [],
    });
  });

  test("refuses, writing nothing, when gog is missing, a Setting is unset, or gog exits unexpectedly", () => {
    const places = [
      madeUpHost({ settings: true }),
      madeUpHost({ settings: false }),
      madeUpHost({ settings: true, missingExit: 1 }),
    ] as const;
    const before = readdirSync(fixtureFolder)
      .map((file) => readFileSync(join(fixtureFolder, file), "utf8"))
      .join("\n");
    expect(run(places[0], null)).toThrow("gog is missing from PATH");
    expect(run(places[1])).toThrow(
      "the keep-account or keep-folder user Setting is not set",
    );
    expect(run(places[2])).toThrow("drive-get-missing exited 1");
    expect(
      places.map((place) =>
        readdirSync(place.fixtures)
          .map((file) => readFileSync(join(place.fixtures, file), "utf8"))
          .join("\n"),
      ),
    ).toEqual([before, before, before]);
  });

  test("a leak the scrub missed is named by case, never by value", () => {
    const real = { account: madeUpAccount, folder: madeUpFolder };
    const [first] = cases(real);
    const problems = leakProblems(
      [
        {
          ...first,
          output: {
            args: first.args,
            exitCode: 0,
            stdout: "",
            stderr: "",
          },
        },
      ],
      real,
    );
    expect({
      problems,
      named: problems.some((problem) => problem.includes(madeUpAccount)),
    }).toEqual({
      problems: [
        "auth-status: a leak of 36 characters",
        "auth-status: a Setting value",
      ],
      named: false,
    });
  });
});
