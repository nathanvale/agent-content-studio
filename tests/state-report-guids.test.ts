import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePreview, skeleton } from "./support/skeleton.ts";

const guidA = "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000011";
const guidB = "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000022";

function cataloguePath(
  studio: ReturnType<typeof skeleton>,
  ...segments: readonly string[]
): string {
  return join(studio.stateRoot, "catalogue", ...segments);
}

async function promotedArtifact(
  studio: ReturnType<typeof skeleton>,
  run: string,
): Promise<string> {
  const key = await makePreview(studio, run);
  const promoted = await studio.run(["artifact", "promote", key]);
  expect(promoted).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  return key;
}

function unreadableLines(data: unknown): readonly string[] {
  const lines: unknown = Reflect.get(Object(data), "unreadable");
  return Array.isArray(lines) ? lines.map(String) : [];
}

describe("E1 and E2: state report checks guid records", () => {
  test("E1: state report names a broken, a missing, and a different guid record, and still lists every healthy Episode", async () => {
    const studio = skeleton();
    const healthy = await promotedArtifact(studio, "run-healthy");
    const missing = await promotedArtifact(studio, "run-missing");
    const withdrawn = await promotedArtifact(studio, "run-withdrawn");
    const different = await promotedArtifact(studio, "run-different");
    const torn = await promotedArtifact(studio, "run-torn");

    await studio.run(["episode", "publish", healthy, "--feed", "test"]);
    await studio.run(["episode", "publish", missing, "--feed", "test"]);
    await studio.run(["episode", "publish", different, "--feed", "test"]);
    await studio.run(["episode", "publish", torn, "--feed", "test"]);
    writeFileSync(
      cataloguePath(studio, "episodes", "test", `${torn}.guid.json`),
      "{ torn",
    );

    rmSync(cataloguePath(studio, "episodes", "test", `${missing}.guid.json`));
    writeFileSync(
      cataloguePath(studio, "episodes", "test", `${withdrawn}.json`),
      JSON.stringify({
        feed: "test",
        artifactKey: withdrawn,
        guid: guidA,
        stage: "withdrawn",
        audioAddress: "https://origin.example/test/withdrawn.m4a",
      }),
    );
    writeFileSync(
      cataloguePath(studio, "episodes", "test", `${different}.guid.json`),
      JSON.stringify({ feed: "test", artifactKey: different, guid: guidB }),
    );
    writeFileSync(
      cataloguePath(studio, "episodes", "test", "art-run-broken.guid.json"),
      "{ torn",
    );

    const report = await studio.run(["state", "report"]);
    expect(report).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
    const rawEpisodes: unknown = Reflect.get(Object(report.data), "episodes");
    const episodeArtifacts = Array.isArray(rawEpisodes)
      ? rawEpisodes.map((entry) =>
          String(Reflect.get(Object(entry), "artifact")),
        )
      : [];
    expect(episodeArtifacts).toContain(healthy);
    expect(episodeArtifacts).toContain(missing);
    expect(episodeArtifacts).toContain(withdrawn);
    expect(episodeArtifacts).toContain(different);

    const linesAbout = unreadableLines(report.data);
    expect(linesAbout).toHaveLength(5);
    const lineAbout = (record: string) =>
      linesAbout.find((line) => line.includes(record)) ?? "";
    expect(lineAbout("art-run-broken.guid.json")).toContain(
      "do not remove this record",
    );
    expect(lineAbout(`${missing}.guid.json`)).toContain(
      `run episode publish ${missing} --feed test again`,
    );
    expect(lineAbout(`${withdrawn}.guid.json`)).toContain(
      "nothing needs doing",
    );
    expect(lineAbout(`${different}.guid.json`)).toContain(guidB);
    expect(lineAbout(`${torn}.guid.json`)).toContain("can be removed");
    expect(lineAbout(`${torn}.guid.json`)).toContain("run state report again");
    expect(linesAbout.join("\n")).not.toContain(healthy);

    rmSync(cataloguePath(studio, "episodes", "test", `${torn}.guid.json`));
    expect(
      await studio.run(["episode", "publish", torn, "--feed", "test"]),
    ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(studio.fakes.publish.published).toHaveLength(4);
  });

  test("a broken guid record is never advised away while only the Feed may know the guid", async () => {
    const broken: string[] = [];
    const studio = skeleton({
      publishScript: {
        onPublish: () => {
          for (const path of broken) mkdirSync(path, { recursive: true });
        },
      },
    });
    const key = await promotedArtifact(studio, "run-only-feed");
    const episodePath = cataloguePath(
      studio,
      "episodes",
      "test",
      `${key}.json`,
    );
    broken.push(episodePath);
    expect(
      (await studio.run(["episode", "publish", key, "--feed", "test"]))
        .causeCode,
    ).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    expect(studio.fakes.publish.published).toHaveLength(1);
    rmSync(episodePath, { recursive: true });
    writeFileSync(
      cataloguePath(studio, "episodes", "test", `${key}.guid.json`),
      "{ torn",
    );

    const lines = unreadableLines((await studio.run(["state", "report"])).data);
    const line = lines.find((text) => text.includes(`${key}.guid.json`)) ?? "";
    expect(line).toContain("The Feed may already hold this Episode");
    expect(line).toContain("write back the guid the Feed shows");
    expect(line).not.toContain("can be removed");
  });

  test("a missing guid record is not promised back while publish would refuse", async () => {
    const studio = skeleton();
    const key = await promotedArtifact(studio, "run-no-audio");
    await studio.run(["episode", "publish", key, "--feed", "test"]);
    rmSync(cataloguePath(studio, "episodes", "test", `${key}.guid.json`));
    rmSync(cataloguePath(studio, "artifacts", `${key}.final.audio`));

    const refused = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    expect(refused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    const lines = unreadableLines((await studio.run(["state", "report"])).data);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("publish refuses for now");
    expect(lines[0]).toContain(refused.message);
  });

  test("a guid record copied from another Episode gets the same reason from publish and from state report", async () => {
    const studio = skeleton();
    const key = await promotedArtifact(studio, "run-copied");
    const folder = cataloguePath(studio, "episodes", "test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${key}.guid.json`),
      JSON.stringify({ feed: "test", artifactKey: "art-run-z", guid: guidA }),
    );
    const refused = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    const [line = ""] = unreadableLines(
      (await studio.run(["state", "report"])).data,
    );
    const reason = line.split(". ")[0] ?? "";
    expect(reason).not.toBe("");
    expect(refused.message).toContain(reason);
  });

  test("E2: an interrupted publish with a readable guid record and no Episode is not called broken", async () => {
    const studio = skeleton({ credentialsScript: { forgetAfterLeases: 1 } });
    const key = await promotedArtifact(studio, "run-e2");
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_CHANGE_PARTIAL" });

    const report = await studio.run(["state", "report"]);
    expect(report).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        episodes: [],
        unreadable: [],
      },
    });
  });
});
