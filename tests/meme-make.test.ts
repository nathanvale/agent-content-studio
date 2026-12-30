import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { planSha256Of, requestFor } from "../src/concept/rules.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import {
  aSha256,
  madeUpConcept,
  makePicture,
  planMeme,
  promoteMeme,
  setTestSpendingCap,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe("a written Concept becomes an approved, kept picture with no terminal", () => {
  test("plan, yes, look, approve and keep give data at every step", async () => {
    const studio = skeleton();
    const { plan, run, fingerprint, yes, path } = await planMeme(studio);
    expect<unknown>(plan.data).toEqual({
      run: "run-test-1",
      caption: madeUpConcept.caption,
      scene: madeUpConcept.scene,
      finishedPrompt: madeUpConcept.scene,
      size: "1024x1536",
      quality: "medium",
      archetypes: [{ name: "meme-image", version: 1 }],
      packs: [],
      style: null,
      items: [],
      references: [],
      joke: null,
      why: null,
      request: {
        run: "run-test-1",
        caption: madeUpConcept.caption,
        prompt: madeUpConcept.scene,
        size: "1024x1536",
        quality: "medium",
        references: [],
      },
      fingerprint: aSha256,
      cost: { kind: "estimate", usCents: 7 },
      offLimits: { status: "not-set" },
      spending: {
        month: "1970-01",
        capUsd: null,
        capUsCents: null,
        spentUsCents: 0,
        heldUsCents: 0,
        totalUsCents: 0,
        byLabel: [],
        day: "1970-01-01",
        dayCount: 0,
        dayLimit: 20,
        stopped: false,
        wouldRefuse:
          "No monthly spending cap is set, so no picture can be drawn. Run spending cap plan --usd <amount> to set a cap first.",
      },
      yesCommand: [
        "meme",
        "make",
        "--concept",
        path,
        "--run",
        run,
        "--yes",
        fingerprint,
      ],
    });
    expect(plan.message).toContain("Estimated cost: 7 US cents");
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(studio.fakes.imageStudio.calls).toEqual([`look ${run}`]);

    await setTestSpendingCap(studio.stateRoot);
    const made = await studio.run([...yes, "--asked-by", "sam-example"]);
    const preview = {
      run,
      askedBy: "sam-example",
      state: "done",
      artifact: `art-${run}`,
      stage: "preview",
      image: join(
        studio.stateRoot,
        "catalogue",
        "artifacts",
        `art-${run}.preview.png`,
      ),
      cost: { kind: "real", usCents: 6.4 },
      cause: null,
      meme: run,
      number: 1,
    };
    expect(made).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect<unknown>(made.data).toEqual(preview);
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: preview,
    });

    expect(await promoteMeme(studio, `art-${run}`)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { artifact: `art-${run}`, stage: "final" },
    });
    const looked = await studio.run(["meme", "look", run]);
    expect(looked.data).toMatchObject({ state: "done", stage: "final" });
    expect(readFileSync(textIn(looked.data, "image"))).toEqual(
      readFileSync(preview.image),
    );

    const [copy, ...more] = studio.fakes.keep.puts;
    expect(more).toEqual([]);
    const files = new Map(
      copy?.files.map((file) => [file.path, file.bytes] as const),
    );
    expect([...files.keys()]).toEqual([
      "bagit.txt",
      "data/image.png",
      "data/provenance.json",
      "data/concept.json",
      "manifest-sha256.txt",
    ]);
    expect(Buffer.from(files.get("data/image.png") ?? [])).toEqual(
      readFileSync(preview.image),
    );
    expect(text(files.get("data/concept.json"))).toBe(
      readFileSync(path, "utf8"),
    );
    expect(JSON.parse(text(files.get("data/provenance.json")))).toEqual({
      kind: "drawn",
      conceptSha256: aSha256,
      requestSha256: fingerprint,
      sent: {
        caption: madeUpConcept.caption,
        prompt: madeUpConcept.scene,
        size: "1024x1536",
        quality: "medium",
        references: [],
      },
      studio: "fake-image-studio",
      askedBy: "sam-example",
      costUsCents: 6.4,
      settings: {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        profile: null,
        values: [],
      },
      style: null,
      items: [],
      references: [],
    });
    expect(copy?.name).not.toContain("sam-example");
  });
});

describe("a yes starts only the request it was given for", () => {
  test("a wrong fingerprint, a changed Concept, another Run key and a missing yes each draw nothing", async () => {
    const studio = skeleton();
    const { path, run, fingerprint, yes } = await planMeme(studio);
    const make = (runKey: string, given: string) => [
      "meme",
      "make",
      "--concept",
      path,
      "--run",
      runKey,
      "--yes",
      given,
    ];
    const refused = [
      await studio.run(make(run, "0".repeat(64))),
      await studio.run(make("run-another", fingerprint)),
    ];
    for (const change of [
      { caption: "High tide" },
      { scene: "A made-up crab holds a tiny kite" },
      { size: "1024x1024" },
    ]) {
      writeConcept(studio, { ...madeUpConcept, ...change });
      refused.push(await studio.run(yes));
    }
    expect(refused.length).toBe(5);
    for (const result of refused)
      expect(result).toMatchObject({
        causeCode: "DOMAIN_YES_MISMATCH",
        transactionState: "unchanged",
        message: textWith(
          "This command sent nothing to an image Studio and spent nothing",
        ),
      });
    expect(await studio.run(make(run, "").slice(0, -2))).toMatchObject({
      causeCode: "USAGE_INVALID_INVOCATION",
    });
    expect(studio.fakes.imageStudio.calls).toEqual([`look ${run}`]);
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test("a Run started with one request refuses another, even with that request's own fingerprint", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio({ kind: "not-sent" }),
    });
    await setTestSpendingCap(studio.stateRoot);
    const { path, run, yes } = await planMeme(studio);
    await studio.run(yes);
    studio.fakes.imageStudio.answer = undefined;
    const callsBefore = [...studio.fakes.imageStudio.calls];
    const changed = {
      ...madeUpConcept,
      caption: "High tide",
      why: null,
      joke: null,
      items: { characters: [], props: [], places: [] },
    };
    writeConcept(studio, {
      caption: changed.caption,
      scene: changed.scene,
      size: changed.size,
    });
    const key = RunKey.parse(run);
    if (!key.ok) throw new Error(key.cause);
    const fingerprint = planSha256Of(
      requestFor(key.value, { ...changed, answers: null }, changed.scene, []),
      {
        kind: "studio",
        studio: "fake-image-studio",
      },
      {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        items: [],
      },
    );
    expect(
      await studio.run([
        "meme",
        "make",
        "--concept",
        path,
        "--run",
        run,
        "--yes",
        fingerprint,
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
      message:
        "Run run-test-1 was started with a different request. This command sent nothing to an image Studio and spent nothing.",
    });
    expect(studio.fakes.imageStudio.calls).toEqual(callsBefore);
  });

  test("saying the same yes twice sends one request, and the second command speaks only for itself", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { yes } = await planMeme(studio);
    await studio.run(yes);
    const second = await studio.run(yes);
    expect(second).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
      message:
        "Run run-test-1 already has its picture. This command sent nothing to an image Studio and spent nothing.",
    });
    expect(second.message).not.toContain("Nothing was sent or spent for Run");
    expect(studio.fakes.imageStudio.sent.length).toBe(1);
  });

  test("a drawing image Studio refuses --made-with and --source-type", async () => {
    const studio = skeleton();
    const path = writeConcept(studio);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--made-with",
        "a drawing app",
        "--source-type",
        "digitalCreation",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_HAND_IN_INVALID",
      message: textWith(
        "This command sent nothing to an image Studio and spent nothing",
      ),
    });
    expect(studio.fakes.imageStudio.calls).toEqual([]);
  });
});

describe("who asked is recorded and never sent", () => {
  test("the whole outgoing request is the one shown, with no label in it, and the run is recorded before it is sent", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { plan, run, fingerprint, yes } = await planMeme(studio);
    const recorded: unknown[] = [];
    studio.fakes.imageStudio.onSend = () => {
      const path = join(studio.stateRoot, "catalogue", "runs", `${run}.json`);
      recorded.push(JSON.parse(readFileSync(path, "utf8")));
    };
    await studio.run([...yes, "--asked-by", "sam-example"]);
    expect(recorded).toEqual([
      {
        run,
        requestSha256: fingerprint,
        askedBy: "sam-example",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
        spending: {
          order: 1,
          day: "1970-01-01",
          month: "1970-01",
          reserved: 70_000,
          settled: null,
          ending: null,
          causeCode: null,
        },
      },
    ]);
    const sent = studio.fakes.imageStudio.sent.map((request) => ({
      ...request,
      run: request.run.text,
    }));
    const shown: unknown = Reflect.get(Object(plan.data), "request");
    expect<unknown>(sent).toEqual([shown]);
    expect(JSON.stringify(studio.fakes.imageStudio.sent)).not.toContain(
      "sam-example",
    );
  });

  test("a rerun under another label is refused and sends nothing, and a rerun with no label keeps the recorded one", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio({
        kind: "refused",
        cause: "The made-up program is not installed",
        repair: "Install it",
      }),
    });
    await setTestSpendingCap(studio.stateRoot);
    const { yes } = await planMeme(studio);
    await studio.run([...yes, "--asked-by", "sam-example"]);
    studio.fakes.imageStudio.answer = undefined;
    const callsBefore = [...studio.fakes.imageStudio.calls];
    expect(
      await studio.run([...yes, "--asked-by", "alex-example"]),
    ).toMatchObject({
      causeCode: "DOMAIN_RUN_LABEL_CHANGED",
      transactionState: "unchanged",
      message:
        "Run run-test-1 was asked for by sam-example, not alex-example. This command sent nothing to an image Studio and spent nothing.",
      repairAction:
        "Leave out --asked-by to keep the recorded label, or run meme make plan to start a new Run.",
    });
    expect(studio.fakes.imageStudio.calls).toEqual(callsBefore);
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { askedBy: "sam-example" },
    });
  });

  test("with no label given, the person who asked is me", async () => {
    const studio = skeleton();
    const run = await makePicture(studio);
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      data: { askedBy: "me" },
    });
  });
});

test("why it is funny is kept with the Concept, and is in neither the request nor its fingerprint", async () => {
  const studio = skeleton();
  await setTestSpendingCap(studio.stateRoot);
  const why = "The umbrella is smaller than the crab";
  const { plan, path, yes, run } = await planMeme(studio, {
    ...madeUpConcept,
    why,
  });
  expect(
    JSON.stringify(Reflect.get(Object(plan.data), "request")),
  ).not.toContain(why);
  const reworded = "A crab needs no umbrella";
  writeConcept(studio, { ...madeUpConcept, why: reworded });
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(JSON.stringify(studio.fakes.imageStudio.sent)).not.toContain(reworded);
  await promoteMeme(studio, `art-${run}`);
  const kept = studio.fakes.keep.puts[0]?.files.find(
    (file) => file.path === "data/concept.json",
  );
  expect(text(kept?.bytes)).toBe(readFileSync(path, "utf8"));
  expect(text(kept?.bytes)).toContain(reworded);
});

test.each([
  ["a list", "is not one JSON object", []],
  [
    "an unknown field",
    "a field this release does not know",
    { ...madeUpConcept, reason: "private words" },
  ],
  ["an empty caption", "no usable caption", { ...madeUpConcept, caption: " " }],
  ["no scene", "no usable scene", { caption: "Low tide", size: "1024x1536" }],
  [
    "a scene over the limit",
    "has a scene of 2001 characters, over the 2000 character limit",
    { ...madeUpConcept, scene: "a".repeat(2001) },
  ],
  [
    "blank words for why it is funny",
    "no usable words for why it is funny",
    { ...madeUpConcept, why: " " },
  ],
  [
    "another size",
    "no size this release can ask for",
    { ...madeUpConcept, size: "4096x4096" },
  ],
])(
  "a Concept with %s is refused before any request, without printing its words",
  async (_, reason, concept) => {
    const studio = skeleton();
    const path = writeConcept(studio, concept);
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(refused.message).not.toContain("private words");
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: textWith(reason),
    });
  },
);

test("a Concept that still says picture is refused with a repair that names scene", async () => {
  const studio = skeleton();
  const { scene, ...rest } = madeUpConcept;
  const path = writeConcept(studio, { ...rest, picture: scene });
  const refused = await studio.run(["meme", "make", "plan", "--concept", path]);
  expect(refused.message).toBe(
    'The Concept has a field this release does not know. Write the Concept as one JSON object with only these fields: "caption" and "scene" (what the picture shows), each text of 1 to 2000 characters, and "size", one of 1024x1024, 1024x1536, 1536x1024. It may also hold "why" (text of the same length that is never sent), "items" (an object with optional "characters", "props" and "places" lists of Merge keys) and "joke" (a Lens needs it).',
  );
  expect(refused).toMatchObject({
    causeCode: "DOMAIN_CONCEPT_UNREADABLE",
    repairAction:
      "Pass --concept with the path of a readable JSON file that holds only a caption, a scene, a size and, if you like, why it is funny (a topper needs it), items, joke (a Lens needs it) and answers (a cover or topper needs it).",
  });
});

test("a Run key belongs to one kind of Artifact", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  expect(
    await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      run,
    ]),
  ).toMatchObject({ causeCode: "DOMAIN_RUN_KEY_INVALID" });
  expect(studio.fakes.studio.created).toEqual([]);

  await makePreview(studio, "run-test-2");
  const { yes } = await planMeme(studio);
  expect(yes).toContain("run-test-2");
  expect(await studio.run(yes)).toMatchObject({ causeCode: "DOMAIN_RUN_USED" });
  expect(studio.fakes.imageStudio.sent.length).toBe(1);
});
