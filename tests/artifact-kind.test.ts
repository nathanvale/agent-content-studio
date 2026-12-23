import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ArtifactKind,
  KindEntry,
  artifactKinds,
} from "../src/artifact/rules.ts";
import type { ArtifactRecord } from "../src/catalogue/catalogue.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Studio = ReturnType<typeof skeleton>;

const recordPath = (studio: Studio, key: string) =>
  join(studio.stateRoot, "catalogue", "artifacts", `${key}.json`);

function recordOf(studio: Studio, key: string): object {
  const record: unknown = JSON.parse(
    readFileSync(recordPath(studio, key), "utf8"),
  );
  if (typeof record !== "object" || record === null)
    throw new Error(`The record of ${key} is not an object.`);
  return record;
}

function setKind(studio: Studio, key: string, kind: unknown): void {
  writeFileSync(
    recordPath(studio, key),
    JSON.stringify({ ...recordOf(studio, key), kind }),
  );
}

async function publishedFrom(studio: Studio, kindOf: () => unknown) {
  const key = await makePreview(studio, "run-kind");
  setKind(studio, key, kindOf());
  const results = [
    await studio.run(["artifact", "promote", "plan", key]),
    await studio.run(["artifact", "promote", key]),
  ];
  setKind(studio, key, kindOf());
  results.push(
    await studio.run(["episode", "publish", "plan", key, "--feed", "test"]),
    await studio.run(["episode", "publish", key, "--feed", "test"]),
    await studio.run(["state", "report"]),
  );
  return {
    results: results.map(({ causeCode, message, data }) => ({
      causeCode,
      message,
      data,
    })),
    kept: studio.fakes.keep.puts,
    published: studio.fakes.publish.published,
  };
}

describe("an Artifact record names its Artifact kind", () => {
  test("a Preview and the final Artifact made from it are both recorded as audio-overview", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-kind");
    expect(recordOf(studio, key)).toMatchObject({
      kind: "audio-overview",
      stage: "preview",
    });
    await studio.run(["artifact", "promote", key]);
    expect(recordOf(studio, key)).toMatchObject({
      kind: "audio-overview",
      stage: "final",
    });
  });

  test("a record written before kinds promotes and publishes exactly as an audio-overview record does", async () => {
    const older = await publishedFrom(skeleton(), () => undefined);
    const current = await publishedFrom(skeleton(), () => "audio-overview");
    expect(older.results.map((result) => result.causeCode)).toEqual([
      "SUCCESS_UNCHANGED",
      "SUCCESS_COMPLETED",
      "SUCCESS_UNCHANGED",
      "SUCCESS_COMPLETED",
      "SUCCESS_UNCHANGED",
    ]);
    expect(older.kept.length).toBe(1);
    expect(older.published.length).toBe(1);
    expect(older).toEqual(current);
  });

  test.each([["made-up-kind"], [null], [7]])(
    "a record of kind %p is unreadable to every command that reads it, not audio",
    async (kind) => {
      const studio = skeleton();
      const preview = await makePreview(studio, "run-preview");
      const final = await makePreview(studio, "run-final");
      await studio.run(["artifact", "promote", final]);
      setKind(studio, preview, kind);
      setKind(studio, final, kind);
      const refusals = [
        await studio.run(["artifact", "promote", "plan", preview]),
        await studio.run(["artifact", "promote", preview]),
        await studio.run([
          "artifact",
          "make",
          "--source",
          studio.note,
          "--run",
          "run-preview",
        ]),
        await studio.run(["episode", "publish", final, "--feed", "test"]),
      ];
      expect(refusals.map((refusal) => refusal.causeCode)).toEqual(
        refusals.map(() => "DOMAIN_STATE_UNREADABLE"),
      );
      expect(await studio.run(["state", "report"])).toMatchObject({
        data: {
          artifacts: [],
          unreadable: [
            expect.stringContaining(`${final}.json is not a catalogue record`),
            expect.stringContaining(
              `${preview}.json is not a catalogue record`,
            ),
          ],
        },
      });
      expect(studio.fakes.studio.created.length).toBe(3);
      expect(studio.fakes.publish.published.length).toBe(0);
    },
  );
});

test("the Plans of an audio overview name its Studio Job, its Keep copy and its quota", async () => {
  const studio = skeleton();
  const key = await makePreview(studio, "run-plan");
  const studioPlan = {
    studioCalls: ["create one audio Job", "wait for the Job"],
    quota: { studioJobs: 1 },
  };
  expect(
    await studio.run(["artifact", "make", "plan", "--source", studio.note]),
  ).toMatchObject({
    message:
      "Plan: one Studio Job makes a Preview of note.md under the draft Profile.",
    data: studioPlan,
  });
  expect(await studio.run(["artifact", "promote", "plan", key])).toMatchObject({
    message:
      "Plan: one Studio Job makes art-run-plan final, then the Keep Port keeps its copy.",
    data: {
      ...studioPlan,
      keepCalls: ["put one copy of the audio, Source and Provenance"],
    },
  });
});

type Compiles<Value, Wanted> = Value extends Wanted ? "compiles" : "refused";
type AudioOnly = Record<ArtifactKind, KindEntry>;
type WithTrial<Parts> = AudioOnly & Record<"trial", Parts>;
type NeededTable = Record<ArtifactKind | "trial", KindEntry>;
type LeftOut<Parts> = {
  [Part in keyof Parts]-?: Compiles<Omit<Parts, Part>, Parts> extends "refused"
    ? never
    : Part;
}[keyof Parts];
type AllNeeded<Parts> = [LeftOut<Parts>] extends [never]
  ? "all needed"
  : LeftOut<Parts>;

test("a trial second kind compiles only when every part of the kind table and its own record are given", () => {
  "compiles" satisfies Compiles<typeof artifactKinds, AudioOnly>;
  "refused" satisfies Compiles<typeof artifactKinds, NeededTable>;
  "refused" satisfies Compiles<AudioOnly, NeededTable>;
  "compiles" satisfies Compiles<WithTrial<KindEntry>, NeededTable>;
  "all needed" satisfies AllNeeded<KindEntry>;
  "all needed" satisfies AllNeeded<KindEntry["settings"]>;
  "all needed" satisfies AllNeeded<KindEntry["keepPaths"]>;
  "all needed" satisfies AllNeeded<KindEntry["plan"]>;
  "refused" satisfies Compiles<
    Omit<ArtifactRecord, "kind"> & { readonly kind: "trial" },
    ArtifactRecord
  >;
});
