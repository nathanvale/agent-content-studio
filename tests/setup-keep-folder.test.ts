import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driveKeepChecksFor } from "../src/commands/keep-wiring.ts";
import type { Check } from "../src/doctor/rules.ts";
import { keepFixes } from "../src/drive/keep-fixes.ts";
import {
  keepAccount,
  keepCheckOutput,
  noFolderState,
} from "./support/fakes/keep-checks-gog.ts";
import { containing } from "./support/keep-checks-reports.ts";
import { fakeKeepGog } from "./support/fakes/keep-gog.ts";
import { foundAt } from "./support/program-ready.ts";
import { skeleton } from "./support/skeleton.ts";

const pass = { status: "pass", cause: "made-up pass", repair: null } as const;

function mac(
  script: Parameters<typeof fakeKeepGog>[0],
  whenLooked: (look: number, settings: string) => void = () => undefined,
) {
  const fake = fakeKeepGog(script);
  let looks = 0;
  const studio = skeleton({
    checks: (inspect, files) => {
      looks += 1;
      whenLooked(looks, settings);
      return driveKeepChecksFor(stateRoot, foundAt(fake.gog))(inspect, files);
    },
  });
  const { stateRoot } = studio;
  mkdirSync(stateRoot, { recursive: true });
  const settings = join(stateRoot, "settings.json");
  writeFileSync(settings, JSON.stringify({ "keep-account": keepAccount }));
  const run = () => studio.run(["setup"]);
  const notes = () =>
    readdirSync(stateRoot).filter((name) => name.startsWith("keep-folder"));
  return { fake, run, notes };
}

describe("Setup makes at most one Keep folder", () => {
  test("a folder another run saved before this one held the lock is seen, so none is made", async () => {
    const { fake, run } = mac({ unlisted: true }, (look, settings) => {
      if (look === 2)
        writeFileSync(
          settings,
          JSON.stringify({
            "keep-account": keepAccount,
            "keep-folder": "made-up-keep-folder-01",
          }),
        );
    });
    expect(await run()).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: { fixed: [], written: [], status: "pass" },
    });
    expect(fake.callsWith("drive search")).toEqual([]);
    expect(fake.callsWith("drive mkdir")).toEqual([]);
  });

  test("a folder Drive did not confirm and does not list stops for the person: Setup never makes another on the strength of an empty search", async () => {
    const { fake, run, notes } = mac({
      made: "folder-made-no-answer",
      unlisted: true,
    });
    expect(await run()).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    for (const result of [await run(), await run()]) {
      expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_UNFINISHED" });
      expect(result.message).toContain("asked Drive for this folder before");
      expect(result.message).toContain(
        'gog --account <keep-account> drive mkdir "Agent Content Studio Keep"',
      );
    }
    expect(fake.callsWith("drive mkdir")).toHaveLength(1);
    expect(notes()).toHaveLength(1);
    expect(notes().join("")).not.toContain("example");
  });

  test("once the folder's ID is saved, nothing is left to remember", async () => {
    const { fake, run, notes } = mac({ made: "folder-made-no-answer" });
    await run();
    expect(notes()).toHaveLength(1);
    expect(await run()).toMatchObject({ data: { written: ["keep-folder"] } });
    expect(notes()).toEqual([]);
    expect(fake.callsWith("drive mkdir")).toHaveLength(1);
  });
});

test("when Setup cannot write down that it asks Drive, it does not ask", async () => {
  const asked: string[] = [];
  const fix = keepFixes({
    account: { ok: true, value: keepAccount },
    folderUnset: true,
    folderState: noFolderState,
    credential: undefined,
    start: (_change, args) => {
      asked.push(args.join(" "));
      const { exitCode, stdout, stderr } =
        keepCheckOutput("folder-search-none");
      return Promise.resolve({
        kind: "exited",
        exitCode: exitCode ?? -1,
        stdout,
        stderr,
      });
    },
    signIn: { ok: true },
    signInMilliseconds: 1,
    clientChosen: false,
  })["keep.folder.ready"];
  expect(
    await fix?.run(() => Promise.reject(new Error("no start"))),
  ).toMatchObject({
    kind: "person",
    said: containing("could not write in its state folder"),
  });
  expect(asked).toEqual([keepCheckOutput("folder-search-none").args.join(" ")]);
});

test("a Setup check that passes once the lock is held, while another still fails, ends as a failed check, not as a broken state folder", async () => {
  let looks = 0;
  const studio = skeleton({
    checks: (): readonly Check[] => {
      looks += 1;
      const first = looks === 1;
      return [
        {
          id: "packages.locked",
          requires: [],
          fix: {
            program: "made-up fix",
            person: false,
            run: () => Promise.reject(new Error("nothing is left to fix")),
          },
          look: () =>
            Promise.resolve(
              first
                ? {
                    status: "fail",
                    cause: "made-up packages",
                    repair: { applicability: "setup", action: "Run setup" },
                  }
                : pass,
            ),
        },
        {
          id: "keep.client.present",
          requires: [],
          look: () =>
            Promise.resolve({
              status: "fail",
              cause: "made-up client",
              repair: { applicability: "person", action: "Make one" },
            }),
        },
      ];
    },
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    exitCode: 3,
    transactionState: "unchanged",
  });
});
