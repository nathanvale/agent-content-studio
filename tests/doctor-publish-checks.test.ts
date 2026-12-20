import { expect, test } from "bun:test";
import {
  publishChecksFor,
  setupChecksFrom,
} from "../src/commands/doctor-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import { FakePublish } from "./support/fakes/publish.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import { skeleton } from "./support/skeleton.ts";

const unconfigured = { kind: "missing", module: "r2" } as const;

const notSetUp = {
  id: "publish.ready",
  port: "publish",
  status: "not set up",
  cause:
    "No Publish Adapter is configured, so Publish is an Extra nobody has asked for yet.",
  repair: {
    applicability: "none",
    action:
      "Nothing to do now: Publish runs on the first episode publish, agent-content-studio episode publish <artifact> --feed <name>",
  },
};

test("with Publish unconfigured, doctor exits 0 and shows publish.ready as not set up with a none repair", async () => {
  const result = await skeleton({
    checks: setupChecksFrom(
      () => localChecks(new FakeCheckout()),
      () => new FakeStudio().checks(),
      publishChecksFor(unconfigured),
    ),
  }).run(["doctor"]);
  const seen: unknown = result;
  expect(seen).toMatchObject({
    exitCode: 0,
    data: {
      status: "not set up",
      checks: [
        { id: "tools.pinned", status: "pass" },
        { id: "packages.locked", status: "pass" },
        { id: "studio.signed-in", status: "pass" },
        notSetUp,
      ],
    },
  });
});

test("the plain doctor view lists the not set up publish.ready row with its none repair", async () => {
  const ran = await skeleton({
    checks: publishChecksFor(unconfigured),
  }).runPlain(["doctor"]);
  expect(ran.exitCode, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(
    "[publish] publish.ready not set up: No Publish Adapter is configured",
  );
  expect(ran.stdout).toContain("Next (none): Nothing to do now:");
});

test("with a Publish Adapter configured, publish.ready passes and says it checks only that an Adapter is configured", async () => {
  const result = await skeleton({
    checks: publishChecksFor({
      kind: "ready",
      port: new FakePublish(["test"], "made-up-secret"),
    }),
  }).run(["doctor", "--verbose"]);
  expect(result).toMatchObject({
    exitCode: 0,
    data: {
      status: "pass",
      checks: [
        {
          id: "publish.ready",
          port: "publish",
          status: "pass",
          cause:
            "A Publish Adapter is configured; publish.ready checks only that, not the origin or its Credential.",
          repair: null,
        },
      ],
    },
  });
});
