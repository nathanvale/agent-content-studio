import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localChecks } from "../src/doctor/local.ts";
import type { FixEnding, FixProgram } from "../src/doctor/rules.ts";
import { publishChecks } from "../src/publish/rules.ts";
import {
  resolveStudioAccount,
  studioAccountQuestion,
} from "../src/settings/rules.ts";
import { studioSignInChecks } from "../src/studio/sign-in-checks.ts";
import { FakeCheckout, installedAsLocked } from "./support/fakes/checkout.ts";
import {
  HandMadeStudioCheck,
  studioAccount,
} from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { skeleton } from "./support/skeleton.ts";
import { notInstalled } from "./support/program-ready.ts";

const ended: FixEnding = { kind: "ended", exitCode: 0, said: "" };

function mac(
  studio: SignInOutput | "no-nlm",
  userLayer: unknown = { "studio-account": studioAccount },
) {
  const account = resolveStudioAccount(userLayer, "/made-up/settings.json");
  const installed = new Map([
    ...installedAsLocked,
    ["turbo", "made-up/node_modules/.bun/turbo@2.10.0/node_modules/turbo"],
  ]);
  const ran: string[] = [];
  const program: FixProgram = (_change, tool, args) => {
    ran.push([tool, ...args].join(" "));
    for (const [name, folder] of installedAsLocked) installed.set(name, folder);
    return Promise.resolve(ended);
  };
  const cli = skeleton({
    checks: () => [
      ...localChecks(new FakeCheckout({ installed }), program),
      ...studioSignInChecks({
        account: account.ok
          ? { ok: true, value: account.value.value }
          : { ...account, applicability: "setup" },
        nlm:
          studio === "no-nlm"
            ? notInstalled
            : new HandMadeStudioCheck(studio).nlm,
        timeoutMilliseconds: 10_000,
        signIn: { kind: "elsewhere", cause: "made-up" },
      }),
      ...publishChecks("missing"),
    ],
    questions: [studioAccountQuestion],
  });
  mkdirSync(cli.stateRoot, { recursive: true });
  writeFileSync(
    join(cli.stateRoot, "settings.json"),
    JSON.stringify(userLayer),
  );
  return { cli, ran };
}

test("with Publish not set up and the Studio signed in, setup runs the local Fix and reaches ready", async () => {
  const { cli, ran } = mac("signed-in");
  expect(await cli.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    exitCode: 0,
    data: { fixed: ["packages.locked"], status: "not set up" },
  });
  expect(ran).toEqual(["bun install --frozen-lockfile"]);
  expect(await cli.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_UNCHANGED",
    exitCode: 0,
    data: { fixed: [], status: "not set up" },
  });
  expect(ran).toHaveLength(1);
});

test("a Studio sign-in that fails with a person repair is listed and never run; publish.ready is never fixed", async () => {
  const { cli, ran } = mac("no-nlm");
  const plan = await cli.run(["setup", "plan"]);
  expect(plan.data).toMatchObject({
    fixes: [{ id: "packages.locked" }],
    person: [{ id: "studio.signed-in" }],
    notYet: [],
  });
  const result = await cli.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_UNFINISHED",
    exitCode: 3,
    effects: { completed: ["packages.locked"] },
  });
  expect(result.message).toContain("studio.signed-in fail");
  expect(result.message).toContain("Install nlm");
  expect(result.message).not.toContain("publish.ready fail");
  expect(ran).toEqual(["bun install --frozen-lockfile"]);
});

test("a Studio sign-in that is unknown with a wait repair is never fixed", async () => {
  const { cli, ran } = mac("offline");
  await cli.run(["setup"]);
  const result = await cli.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "TRANSIENT_NOT_STARTED",
    exitCode: 75,
  });
  expect(result.message).toContain("studio.signed-in unknown");
  expect(ran).toEqual(["bun install --frozen-lockfile"]);
  expect((await cli.run(["setup", "plan"])).data).toMatchObject({
    fixes: [],
    person: [],
    notYet: [],
  });
});

test("a studio-account Setting that is unset is one value Setup asks for, with its flag, and Setup runs nothing before it is given", async () => {
  const { cli, ran } = mac("signed-in", {});
  const plan = await cli.run(["setup", "plan"]);
  expect(plan).toMatchObject({
    exitCode: 0,
    data: {
      fixes: [{ id: "packages.locked" }],
      person: [],
      notYet: [],
      questions: [{ setting: "studio-account", flag: "--studio-account" }],
    },
  });
  const result = await cli.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
    exitCode: 3,
    data: { missing: [{ flag: "--studio-account", cause: "not set" }] },
  });
  expect(ran).toEqual([]);
});
