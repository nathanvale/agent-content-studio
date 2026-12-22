import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtInPacks } from "../src/commands/settings.ts";
import { publishSecret, skeleton } from "./support/skeleton.ts";

function stateFiles(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  let names: string[] = [];
  try {
    names = readdirSync(root, { recursive: true, encoding: "utf8" });
  } catch (error) {
    if (Reflect.get(Object(error), "code") !== "ENOENT") throw error;
  }
  for (const name of names.toSorted()) {
    try {
      files[name] = readFileSync(join(root, name)).toString("base64");
    } catch (error) {
      if (Reflect.get(Object(error), "code") !== "EISDIR") throw error;
    }
  }
  return files;
}

function portCalls(studio: ReturnType<typeof skeleton>) {
  const { fakes } = studio;
  return {
    signIn: [...fakes.signIn.calls],
    studio: [...fakes.studio.calls],
    credentials: [...fakes.credentials.calls],
    publish: [...fakes.publish.calls],
    keep: [...fakes.keep.calls],
  };
}

async function finalArtifact(studio: ReturnType<typeof skeleton>) {
  await studio.run([
    "artifact",
    "make",
    "--source",
    studio.note,
    "--run",
    "run-plan",
  ]);
  await studio.run(["artifact", "promote", "art-run-plan"]);
  return "art-run-plan";
}

describe("AC-02: each Plan prints the resolved Settings with each source Layer, and changes nothing", () => {
  test("artifact make plan resolves the draft Profile over the Pack over the declared default", async () => {
    const studio = skeleton();
    const plan = await studio.run([
      "artifact",
      "make",
      "plan",
      "--source",
      studio.note,
    ]);
    expect(plan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      transactionState: "unchanged",
      effectClass: "inspect",
      data: {
        settings: {
          archetype: "audio-overview",
          packReferences: ["audio-overview@1"],
          profile: "draft",
          values: [
            { name: "language", value: "en", layer: "declared-default" },
            {
              name: "format",
              value: "deep-dive",
              layer: "pack",
              from: "audio-overview@1",
            },
            {
              name: "length",
              value: "short",
              layer: "run",
              from: "profile draft",
            },
            { name: "focus", layer: "pack" },
          ],
        },
        quota: { studioJobs: 1 },
      },
    });
    expect({
      files: stateFiles(studio.stateRoot),
      calls: portCalls(studio),
    }).toEqual({
      files: {},
      calls: {
        signIn: [],
        studio: [],
        credentials: [],
        publish: [],
        keep: [],
      },
    });
  });

  test("artifact promote plan and episode publish plan change no state file and call no Port", async () => {
    const studio = skeleton();
    const preview = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-p",
    ]);
    expect(preview).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    const before = {
      files: stateFiles(studio.stateRoot),
      calls: portCalls(studio),
    };
    const promotePlan = await studio.run([
      "artifact",
      "promote",
      "plan",
      "art-run-p",
    ]);
    expect(promotePlan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        settings: {
          profile: null,
          values: [
            { name: "language", layer: "declared-default" },
            { name: "format", layer: "pack" },
            {
              name: "length",
              value: "default",
              layer: "pack",
              from: "audio-overview@1",
            },
            { name: "focus", layer: "pack" },
          ],
        },
      },
    });
    expect({
      files: stateFiles(studio.stateRoot),
      calls: portCalls(studio),
    }).toEqual(before);
    await studio.run(["artifact", "promote", "art-run-p"]);
    const promoted = {
      files: stateFiles(studio.stateRoot),
      calls: portCalls(studio),
    };
    const publishPlan = await studio.run([
      "episode",
      "publish",
      "plan",
      "art-run-p",
      "--feed",
      "test",
    ]);
    expect(publishPlan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        feed: "test",
        guid: { kind: "minted at publish" },
        settings: {
          profile: null,
          values: [
            { name: "language", layer: "declared-default" },
            { name: "format", layer: "pack", from: "audio-overview@1" },
            { name: "length", layer: "pack", from: "audio-overview@1" },
            { name: "focus", layer: "pack", from: "audio-overview@1" },
          ],
        },
      },
    });
    expect({
      files: stateFiles(studio.stateRoot),
      calls: portCalls(studio),
    }).toEqual(promoted);
  });
});

describe("AC-12: the built-in Pack loads through the Pack parser", () => {
  test("an unknown packFormat is refused with the upgrade repair, and a known one is read", async () => {
    const [builtIn] = builtInPacks;
    const future = skeleton({ packs: [{ ...Object(builtIn), packFormat: 2 }] });
    expect(
      await future.run(["artifact", "make", "plan", "--source", future.note]),
    ).toMatchObject({
      causeCode: "DOMAIN_PACK_UNREADABLE",
      exitCode: 3,
      repairAction:
        "Upgrade agent-content-studio to a release that reads the Pack's packFormat, or repair the Pack the message names.",
    });
    const same = skeleton({ packs: [{ ...Object(builtIn), packFormat: 1 }] });
    expect(
      await same.run(["artifact", "make", "plan", "--source", same.note]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  });

  test("a Pack Setting the Archetype does not declare is refused", async () => {
    const [builtIn] = builtInPacks;
    const stray = skeleton({
      packs: [{ ...Object(builtIn), settings: { voice: "made-up" } }],
    });
    const refused = await stray.run([
      "artifact",
      "make",
      "plan",
      "--source",
      stray.note,
    ]);
    expect(refused).toMatchObject({ causeCode: "DOMAIN_PACK_UNREADABLE" });
  });

  test.each([
    {
      label: "a Pack with a top-level field this release does not know",
      packs: [{ ...Object(builtInPacks[0]), props: [] }],
      message:
        'Pack audio-overview@1 has the field "props", which packFormat 1 does not have. Remove "props" from Pack audio-overview@1; a Pack holds only $schema, packFormat, name, version, settings.',
    },
    {
      label: "two loaded Packs with one Pack reference",
      packs: [
        builtInPacks[0],
        { ...Object(builtInPacks[0]), settings: { length: "long" } },
      ],
      message:
        "Two loaded Packs have the Pack reference audio-overview@1. Keep one of them, or give the changed Pack a new version.",
    },
    {
      label: "two loaded Packs with one Pack reference no Archetype names",
      packs: [
        builtInPacks[0],
        { ...Object(builtInPacks[0]), version: 2 },
        { ...Object(builtInPacks[0]), version: 2 },
      ],
      message:
        "Two loaded Packs have the Pack reference audio-overview@2. Keep one of them, or give the changed Pack a new version.",
    },
  ])("$label is refused", async ({ packs, message }) => {
    const studio = skeleton({ packs });
    expect(
      await studio.run(["artifact", "make", "plan", "--source", studio.note]),
    ).toMatchObject({ causeCode: "DOMAIN_PACK_UNREADABLE", message });
  });

  test("two loaded Packs with one name and different versions are both read", async () => {
    const [builtIn] = builtInPacks;
    const studio = skeleton({
      packs: [builtIn, { ...Object(builtIn), version: 2 }],
    });
    expect(
      await studio.run(["artifact", "make", "plan", "--source", studio.note]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  });
});

describe("AC-05: every refusal names its cause and repair, and no secret reaches output", () => {
  const leaked = async (options: Parameters<typeof skeleton>[0]) => {
    const studio = skeleton(options);
    const key = await finalArtifact(studio);
    const published = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    await studio.run(["state", "report"]);
    return {
      causeCode: published.causeCode,
      outputs: studio.outputs.length,
      leaking: studio.outputs.filter((output) => output.includes(publishSecret))
        .length,
    };
  };

  test.each([
    ["published", {}, "SUCCESS_COMPLETED"],
    [
      "unconfirmed by an Adapter error that carries the secret",
      { publishScript: { failWithSecret: true } },
      "DOMAIN_CHANGE_UNCONFIRMED",
    ],
    [
      "partial after the Credential disappears",
      { credentialsScript: { forgetAfterLeases: 1 } },
      "DOMAIN_CHANGE_PARTIAL",
    ],
  ] as const)(
    "the output of a publish that ends %s never holds the Publish Credential",
    async (_ending, options, causeCode) => {
      expect(await leaked(options)).toEqual({
        causeCode,
        outputs: 4,
        leaking: 0,
      });
    },
  );

  test("control: a Publish Adapter that leaks the Credential into its reply is caught by the same check", async () => {
    const control = await leaked({
      publishScript: { leakSecretInAddress: true },
    });
    expect(control.outputs).toBeGreaterThan(0);
    expect(control.leaking).toBeGreaterThan(0);
  });

  test("each refusal reached on fakes carries its cause in the message and a repair", async () => {
    const studio = skeleton({ credentials: new Map() });
    const id = await finalArtifact(studio);
    const expired = skeleton({
      signIn: { kind: "expired", account: "made-up-account" },
    });
    const cases = [
      [
        studio,
        ["artifact", "make", "--source", join(studio.home, "absent.md")],
        "DOMAIN_SOURCE_UNREADABLE",
        "absent.md",
      ],
      [
        studio,
        ["artifact", "make", "--source", studio.note, "--run", "Bad Run"],
        "DOMAIN_RUN_KEY_INVALID",
        "Run key",
      ],
      [
        studio,
        ["artifact", "promote", "art-nothing-here"],
        "DOMAIN_ARTIFACT_UNKNOWN",
        "art-nothing-here",
      ],
      [
        studio,
        ["artifact", "promote", "plan", id],
        "DOMAIN_ARTIFACT_NOT_PREVIEW",
        "final",
      ],
      [
        studio,
        ["episode", "publish", id, "--feed", "elsewhere"],
        "DOMAIN_FEED_UNKNOWN",
        "elsewhere",
      ],
      [
        studio,
        ["episode", "publish", id, "--feed", "test"],
        "DOMAIN_CREDENTIAL_MISSING",
        "publish-origin",
      ],
      [
        expired,
        ["artifact", "make", "--source", expired.note],
        "DOMAIN_SIGN_IN_NEEDED",
        "expired",
      ],
    ] as const;
    for (const [harness, argv, causeCode, named] of cases) {
      const result = await harness.run(argv);
      expect({
        argv,
        causeCode: result.causeCode,
        exitCode: result.exitCode,
        message: result.message.includes(named) ? named : result.message,
      }).toEqual({
        argv,
        causeCode,
        exitCode: 3,
        message: named,
      });
      expect(result.repairAction?.length ?? 0).toBeGreaterThan(20);
      expect(result.next ?? result.handoff).toBeDefined();
    }
    expect(studio.fakes.publish.published.length).toBe(0);
  });

  test("a Preview is refused at publish with promote first, and a withdrawn Episode is never brought back", async () => {
    const studio = skeleton();
    await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-w",
    ]);
    expect(
      await studio.run(["episode", "publish", "art-run-w", "--feed", "test"]),
    ).toMatchObject({
      causeCode: "DOMAIN_ARTIFACT_NOT_FINAL",
      repairAction:
        "Promote it first with artifact promote, then publish the final Artifact.",
    });
    await studio.run(["artifact", "promote", "art-run-w"]);
    const folder = join(studio.stateRoot, "catalogue", "episodes", "test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "art-run-w.json"),
      JSON.stringify({
        feed: "test",
        artifactKey: "art-run-w",
        guid: "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000099",
        stage: "withdrawn",
        audioAddress: "https://origin.example/test/withdrawn.m4a",
      }),
    );
    expect(
      await studio.run(["episode", "publish", "art-run-w", "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_EPISODE_WITHDRAWN" });
    writeFileSync(join(folder, "art-run-w.json"), "not json");
    expect(
      await studio.run(["episode", "publish", "art-run-w", "--feed", "test"]),
    ).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
    });
    expect(studio.fakes.publish.published.length).toBe(0);
  });
});
