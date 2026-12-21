import { describe, expect, test } from "bun:test";
import { endingFrom, ranKeepFix } from "./support/keep-fix.ts";

const signIn = "keep.account.signed-in";
const remote = { signIn: { ok: false, cause: "made-up cause" } } as const;

async function saidAfter(...run: Parameters<typeof ranKeepFix>) {
  const { ending } = await ranKeepFix(...run);
  return "said" in ending ? ending.said : JSON.stringify(ending);
}

const cutShort = (fixture: string) => ({
  ...endingFrom(fixture),
  truncated: true,
});

describe("Setup says only what gog's answer proves", () => {
  test("an approval gog could not save is not reported as a refused sign-in", async () => {
    const said = await saidAfter(signIn, [endingFrom("sign-in-not-saved")]);
    expect(said).toContain(
      "The person approved the Google sign-in, but gog could not save it",
    );
    expect(said).toContain("gog auth doctor");
    expect(said).not.toContain("made-up keyring");
  });

  test("only another account in the browser proves that gog saved nothing", async () => {
    expect(
      await saidAfter(signIn, [endingFrom("sign-in-other-account")]),
    ).toContain("so gog saved nothing");
    for (const other of ["sign-in-refused", "sign-in-not-saved"])
      expect(await saidAfter(signIn, [endingFrom(other)])).not.toContain(
        "saved nothing",
      );
  });

  test.each([
    ["remote-start", "for 10 minutes from now"],
    [
      "remote-start-reused",
      "for 10 minutes from when it first made that address, in an earlier run",
    ],
  ])("%s gives the address its true time limit", async (started, limit) => {
    expect(await saidAfter(signIn, [endingFrom(started)], remote)).toContain(
      limit,
    );
  });

  test("a cut-short answer is no address, no folder list and no new folder", async () => {
    expect(
      await saidAfter(signIn, [cutShort("remote-start")], remote),
    ).toContain("gog gave no Google sign-in address");
    expect(
      await saidAfter("keep.folder.ready", [cutShort("folder-search-none")]),
    ).toContain("could not look in Drive");
    expect(
      await saidAfter("keep.folder.ready", [
        endingFrom("folder-search-none"),
        cutShort("folder-made"),
      ]),
    ).toContain("Drive did not confirm the new Keep folder");
  });
});

test("the Google client file goes to the client gog uses for that account, not to gog's default one", async () => {
  const status = endingFrom("auth-status-no-client");
  if (status.kind !== "exited") throw new Error("no answer");
  const { asked } = await ranKeepFix("keep.client.present", [
    {
      ...status,
      stdout: status.stdout.replace('"client": "default"', '"client": "work"'),
    },
    endingFrom("client-set"),
  ]);
  expect(asked[1]).toBe(
    "auth credentials set - --client work --json --no-input",
  );
});
