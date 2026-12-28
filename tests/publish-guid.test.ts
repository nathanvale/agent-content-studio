import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { uuidFrom } from "../src/commands/uuid.ts";
import { EpisodeGuid, decideGuid } from "../src/episode/rules.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const otherGuid = "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000099";

async function promotedArtifact(
  studio: ReturnType<typeof skeleton>,
  run: string,
): Promise<string> {
  const key = await makePreview(studio, run);
  const promoted = await studio.run(["artifact", "promote", key]);
  expect(promoted).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  return key;
}

function episodeFile(
  studio: ReturnType<typeof skeleton>,
  feed: string,
  name: string,
): string {
  return join(studio.stateRoot, "catalogue", "episodes", feed, name);
}

function audioFile(studio: ReturnType<typeof skeleton>, key: string): string {
  return join(studio.stateRoot, "catalogue", "artifacts", `${key}.final.audio`);
}

describe("publish keeps its guid when the guid record is lost or disagrees", () => {
  test("A1: publish, delete the guid record, publish again keeps the same guid, leaves one Episode in the Feed, and restores the guid record", async () => {
    const studio = skeleton();
    const key = await promotedArtifact(studio, "run-a1");
    const argv = ["episode", "publish", key, "--feed", "test"];
    const first = await studio.run(argv);
    expect(first).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    const guid = String(Reflect.get(Object(first.data), "guid"));
    const guidPath = episodeFile(studio, "test", `${key}.guid.json`);
    expect(existsSync(guidPath)).toBe(true);
    rmSync(guidPath);
    expect(existsSync(guidPath)).toBe(false);

    const second = await studio.run(argv);
    expect(second).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { artifact: key, feed: "test", guid },
    });
    expect(studio.fakes.publish.published.length).toBe(1);
    expect(existsSync(guidPath)).toBe(true);
    expect(JSON.parse(readFileSync(guidPath, "utf8"))).toEqual({
      feed: "test",
      artifactKey: key,
      guid,
    });
  });

  test("A2: two records with different guids are refused, both records are named, and nothing is published", async () => {
    const studio = skeleton();
    const key = await promotedArtifact(studio, "run-a2");
    const first = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    const originalGuid = String(Reflect.get(Object(first.data), "guid"));
    const guidPath = episodeFile(studio, "test", `${key}.guid.json`);
    writeFileSync(
      guidPath,
      JSON.stringify({ feed: "test", artifactKey: key, guid: otherGuid }),
    );
    const publishedBefore = studio.fakes.publish.published.length;

    const refused = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      exitCode: 3,
      transactionState: "unchanged",
    });
    expect(refused.message).toContain(otherGuid);
    expect(refused.message).toContain(originalGuid);
    expect(refused.message).toContain("guid record");
    expect(refused.message).toContain("Episode record");
    expect(studio.fakes.publish.published.length).toBe(publishedBefore);
  });
});

describe("publish checks local state again under the lock", () => {
  test("B1: an Episode withdrawn after the first check and before the lock is refused with no effect and no Publish call", async () => {
    let key = "";
    let withdraw = () => {};
    const studio = skeleton({
      publishScript: {
        onHasFeed: () => {
          withdraw();
        },
      },
    });
    key = await promotedArtifact(studio, "run-b1");
    withdraw = () => {
      const folder = join(studio.stateRoot, "catalogue", "episodes", "test");
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, `${key}.json`),
        JSON.stringify({
          feed: "test",
          artifactKey: key,
          guid: otherGuid,
          stage: "withdrawn",
          audioAddress: "https://origin.example/test/withdrawn.m4a",
        }),
      );
    };

    const refused = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_EPISODE_WITHDRAWN",
      exitCode: 3,
      transactionState: "unchanged",
    });
    expect(studio.fakes.publish.published.length).toBe(0);
    expect(
      studio.fakes.publish.calls.filter((call) => !call.startsWith("hasFeed")),
    ).toEqual([]);
    expect(existsSync(episodeFile(studio, "test", `${key}.guid.json`))).toBe(
      false,
    );
  });

  test("B2: final audio changed after the first check and before the lock is refused with no effect and no Publish call", async () => {
    let key = "";
    let mutateAudio = () => {};
    const studio = skeleton({
      publishScript: {
        onHasFeed: () => {
          mutateAudio();
        },
      },
    });
    key = await promotedArtifact(studio, "run-b2");
    mutateAudio = () => {
      writeFileSync(audioFile(studio, key), "changed under the lock");
    };

    const refused = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      exitCode: 3,
      transactionState: "unchanged",
    });
    expect(refused.message).toContain("SHA-256 differs");
    expect(studio.fakes.publish.published.length).toBe(0);
    expect(
      studio.fakes.publish.calls.filter((call) => !call.startsWith("hasFeed")),
    ).toEqual([]);
  });
});

function nextRandom(state: { value: number }): number {
  state.value = (Math.imul(state.value, 1_664_525) + 1_013_904_223) >>> 0;
  return state.value;
}

function randomGuid(state: { value: number }): EpisodeGuid {
  const milliseconds =
    nextRandom(state) * 0x10000 + (nextRandom(state) & 0xffff);
  const bytes = new Uint8Array(10);
  for (let index = 0; index < bytes.length; index += 1)
    bytes[index] = nextRandom(state) & 0xff;
  const parsed = EpisodeGuid.parse(`urn:uuid:${uuidFrom(milliseconds, bytes)}`);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

const guidDecisionTable = [
  { guidState: "found", episodeState: "none", answer: "keep-guid" },
  { guidState: "found", episodeState: "same", answer: "keep-guid" },
  { guidState: "found", episodeState: "other", answer: "conflict" },
  { guidState: "missing", episodeState: "other", answer: "keep-episode" },
  { guidState: "missing", episodeState: "none", answer: "mint" },
  { guidState: "unreadable", episodeState: "none", answer: "unreadable" },
  { guidState: "unreadable", episodeState: "other", answer: "unreadable" },
] as const;

type TableRow = (typeof guidDecisionTable)[number];

function buildGuidInput(
  row: TableRow,
  first: EpisodeGuid,
  second: EpisodeGuid,
  reason: string,
): {
  readonly guidRecord: Parameters<typeof decideGuid>[0];
  readonly episodeGuid: EpisodeGuid | null;
} {
  const guidRecord: Parameters<typeof decideGuid>[0] =
    row.guidState === "found"
      ? { kind: "found", value: first }
      : row.guidState === "missing"
        ? { kind: "missing" }
        : { kind: "unreadable", reason };
  const episodeGuid =
    row.episodeState === "none"
      ? null
      : row.episodeState === "same"
        ? first
        : second;
  return { guidRecord, episodeGuid };
}

function assertGuidDecision(
  row: TableRow,
  first: EpisodeGuid,
  second: EpisodeGuid,
  reason: string,
  result: ReturnType<typeof decideGuid>,
): void {
  switch (row.answer) {
    case "keep-guid":
      expect(result).toEqual({
        kind: "keep",
        guid: first,
        from: "guid-record",
      });
      return;
    case "keep-episode":
      expect(result).toEqual({
        kind: "keep",
        guid: second,
        from: "episode-record",
      });
      return;
    case "mint":
      expect(result).toEqual({ kind: "mint" });
      return;
    case "unreadable":
      expect(result).toEqual({ kind: "unreadable", reason });
      return;
    case "conflict":
      expect(result).toMatchObject({
        kind: "conflict",
        guidRecord: first,
        episodeRecord: second,
      });
      if (result.kind === "conflict") {
        expect(result.cause).toContain(first.text);
        expect(result.cause).toContain(second.text);
        expect(result.cause).toContain("guid record");
        expect(result.cause).toContain("Episode record");
      }
      return;
    default: {
      const unhandled: never = row;
      throw new Error(String(unhandled));
    }
  }
}

describe("generated: decideGuid matches the decision table across random keys", () => {
  test("every combination of guid record and Episode record matches the table", () => {
    const rawSeed = process.env["SEED"];
    const seed =
      rawSeed !== undefined && /^\d+$/.test(rawSeed)
        ? Number.parseInt(rawSeed, 10) >>> 0
        : Date.now() >>> 0;
    process.stdout.write(`decideGuid generated test seed: ${String(seed)}\n`);
    const rng = { value: seed };

    for (let round = 0; round < 50; round += 1) {
      const first = randomGuid(rng);
      let second = randomGuid(rng);
      while (second.text === first.text) second = randomGuid(rng);
      const reason = `record-${String(round)} is unreadable`;

      for (const row of guidDecisionTable) {
        const { guidRecord, episodeGuid } = buildGuidInput(
          row,
          first,
          second,
          reason,
        );
        assertGuidDecision(
          row,
          first,
          second,
          reason,
          decideGuid(guidRecord, episodeGuid),
        );
      }
    }
  });
});
