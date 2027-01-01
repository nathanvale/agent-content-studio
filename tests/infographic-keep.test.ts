import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { setTestSpendingCap } from "./support/meme.ts";
import {
  artifact,
  description,
  keepYes,
  keyMessage,
  noteStudio,
  noteText,
  outlineStudio,
  promotePlan,
} from "./support/infographic.ts";

const opening = `Infographic ${JSON.stringify(keyMessage)}.`;
const containing = (part: string): unknown => expect.stringContaining(part);
const nextTime = "Reworded: a crab hides from the tide.";

function driveKeep(drive: RecordedDrive) {
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: "made-up@example.com" },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

async function waiting(options: Parameters<typeof noteStudio>[0] = {}) {
  const studio = noteStudio(options);
  await studio.run(await studio.yes());
  return studio;
}

function filesOf(keep: FakeKeep) {
  return new Map(
    keep.puts.flatMap(({ files }) =>
      files.map(({ path, bytes }) => [path, bytes] as const),
    ),
  );
}

function textOf(files: ReadonlyMap<string, Uint8Array>, path: string) {
  return new TextDecoder().decode(files.get(path));
}

describe("the yes to keep", () => {
  test("a yes keeps the exact picture with its description, note and Provenance, and gives the link", async () => {
    const keepPort = new FakeKeep();
    const studio = await waiting({ keepPort });
    const planned = await promotePlan(studio);
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(planned.message.startsWith(opening)).toBe(true);
    expect(planned).toMatchObject({
      data: { artifact, keyMessage, description, note: "same" },
    });
    expect(keepPort.puts).toEqual([]);
    const kept = await studio.run(await keepYes(studio));
    const files = filesOf(keepPort);
    expect([...files.keys()].toSorted()).toEqual([
      "bagit.txt",
      "data/description.txt",
      "data/image.png",
      "data/provenance.json",
      "data/source.md",
      "manifest-sha256.txt",
    ]);
    expect(files.get("data/image.png")).toEqual(studio.drawing.image);
    expect(textOf(files, "data/description.txt")).toBe(description);
    expect(textOf(files, "data/source.md")).toBe(noteText);
    expect(JSON.parse(textOf(files, "data/provenance.json"))).toMatchObject({
      studio: "fake-note-studio",
      madeBy: "fake",
      keyMessage,
    });
    const everything = [...files.keys()]
      .map((path) => textOf(files, path))
      .join("");
    expect(everything).not.toContain(studio.home);
    expect(kept.causeCode).toBe("SUCCESS_COMPLETED");
    expect(kept.message).toMatch(
      /^Infographic "Low tide .*"\. Picture: https:\/\/keep\.example\/.*\/data\/image\.png\. It is final, and your Keep folder holds its copy\. There is nothing more to do\.$/,
    );
  });

  test("the copy also holds the Outline when there was one", async () => {
    const keepPort = new FakeKeep();
    const studio = outlineStudio(undefined, { keepPort });
    await setTestSpendingCap(studio.stateRoot);
    await studio.run(await studio.yes());
    await studio.run(await keepYes(studio));
    expect(
      JSON.parse(textOf(filesOf(keepPort), "data/outline.json")),
    ).toMatchObject({ keyMessage, layout: "one column, top to bottom" });
  });

  test("no yes, a wrong yes and a yes for another description keep nothing, and the right yes keeps one copy", async () => {
    const keepPort = new FakeKeep();
    const studio = await waiting({ keepPort });
    const right = await keepYes(studio);
    const promote = ["artifact", "promote", artifact];
    const refused = [
      await studio.run([...promote, "--description", description]),
      await studio.run([
        ...promote,
        "--description",
        description,
        "--yes",
        "f".repeat(64),
      ]),
      await studio.run(
        right.map((item) => (item === description ? nextTime : item)),
      ),
    ];
    expect(refused.map(({ causeCode }) => causeCode)).toEqual([
      "DOMAIN_YES_MISMATCH",
      "DOMAIN_YES_MISMATCH",
      "DOMAIN_YES_MISMATCH",
    ]);
    expect(refused.every(({ message }) => message.startsWith(opening))).toBe(
      true,
    );
    expect(keepPort.puts).toEqual([]);
    expect(
      existsSync(
        studio.catalogue.root + `/artifacts/${artifact}.description.txt`,
      ),
    ).toBe(false);
    expect((await studio.run(right)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(keepPort.puts).toHaveLength(1);
  });

  test("without a written description, both commands are refused and say how to add one", async () => {
    const studio = await waiting();
    const [, , , , yes = ""] = await keepYes(studio);
    const refused = [
      await studio.run(["artifact", "promote", "plan", artifact]),
      await studio.run(["artifact", "promote", artifact, "--yes", yes]),
      await promotePlan(studio, "two\nlines"),
    ];
    expect<unknown>(refused.map(({ message }) => message)).toEqual([
      containing("has no written description yet"),
      containing("has no written description yet"),
      containing("must be plain text on one line"),
    ]);
    for (const { causeCode, message } of refused) {
      expect(causeCode).toBe("DOMAIN_DESCRIPTION_REFUSED");
      expect(message).toContain(
        `add --description "what the picture shows, in a few sentences" to artifact promote plan ${artifact}`,
      );
    }
  });

  test("a picture that changed after it was made is refused, and nothing is kept", async () => {
    const keepPort = new FakeKeep();
    const studio = await waiting({ keepPort });
    const right = await keepYes(studio);
    writeFileSync(
      join(studio.stateRoot, `catalogue/artifacts/${artifact}.preview.png`),
      "made-up other bytes",
    );
    const refused = await studio.run(right);
    expect(refused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain("The picture of");
    expect(keepPort.puts).toEqual([]);
  });

  test("a changed or missing note is told in the Plan and blocks nothing", async () => {
    const studio = await waiting();
    writeFileSync(join(studio.home, "tides.md"), "changed");
    const changed = await promotePlan(studio);
    expect(changed.message).toContain("changed after this was made");
    rmSync(join(studio.home, "tides.md"));
    const missing = await promotePlan(studio);
    expect(missing.message).toContain("was moved or deleted");
    expect(missing.message).not.toContain(join(studio.home, "tides.md"));
    expect((await studio.run(await keepYes(studio))).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );
  });

  test("a damaged saved description is refused, not replaced", async () => {
    const studio = await waiting();
    const saved = join(
      studio.catalogue.root,
      `artifacts/${artifact}.description.txt`,
    );
    for (const damaged of ["", "two\nlines"]) {
      writeFileSync(saved, damaged);
      const refused = await promotePlan(studio);
      expect(refused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
      expect(refused.message).toContain("The written description of");
    }
  });

  test("only an infographic takes a written description", async () => {
    const studio = noteStudio();
    await studio.run(["artifact", "make", "--source", studio.note]);
    const refused = [
      await promotePlan(studio),
      await studio.run([
        "artifact",
        "promote",
        artifact,
        "--description",
        description,
      ]),
    ];
    expect(refused.map(({ causeCode }) => causeCode)).toEqual([
      "DOMAIN_DESCRIPTION_REFUSED",
      "DOMAIN_DESCRIPTION_REFUSED",
    ]);
    expect(refused[1]?.message).toContain("is not an infographic");
  });
});

describe("one Keep copy", () => {
  test("approving again changes nothing and gives the same key message and link, whatever the description", async () => {
    const keepPort = new FakeKeep();
    const studio = await waiting({ keepPort });
    const right = await keepYes(studio);
    const kept = await studio.run(right);
    const again = await studio.run(right);
    const reworded = await studio.run([
      "artifact",
      "promote",
      artifact,
      "--description",
      nextTime,
    ]);
    expect([again.causeCode, reworded.causeCode]).toEqual([
      "DOMAIN_INFOGRAPHIC_FINAL",
      "DOMAIN_INFOGRAPHIC_FINAL",
    ]);
    expect([again.message, reworded.message]).toEqual([
      kept.message,
      kept.message,
    ]);
    expect(keepPort.puts).toHaveLength(1);
  });

  test("a save cut off in Drive is finished as the same one copy, even with a reworded description", async () => {
    const drive = new RecordedDrive({ rateLimitUploads: [3] });
    const studio = await waiting({
      madeBy: "real",
      keepPort: driveKeep(drive),
    });
    const cutOff = await studio.run(await keepYes(studio));
    expect(cutOff.causeCode).not.toBe("SUCCESS_COMPLETED");
    expect(cutOff.message.startsWith(opening)).toBe(true);
    const planned = await promotePlan(studio, nextTime);
    expect(planned).toMatchObject({ data: { description } });
    expect(planned.message).toContain(
      "An earlier try already saved a written description, so that one is used and yours is not.",
    );
    const finished = await studio.run(await keepYes(studio, nextTime));
    expect(finished.causeCode).toBe("SUCCESS_COMPLETED");
    const names = [...drive.entries.values()].map(({ name }) => name);
    expect(names.filter((name) => name === "description.txt")).toHaveLength(1);
    expect(names.filter((name) => name === "image.png")).toHaveLength(1);
    expect(names.filter((name) => /^[0-9a-f]{64}$/.test(name))).toHaveLength(1);
    expect(finished.message).toContain("https://drive.google.com/file/d/");
  });

  test("once a written description is saved, another description is refused before upload, while the saved one or none finishes the copy", async () => {
    for (const withDescription of [true, false]) {
      const drive = new RecordedDrive({ rateLimitUploads: [3] });
      const studio = await waiting({
        madeBy: "real",
        keepPort: driveKeep(drive),
      });
      const right = await keepYes(studio);
      const [, , , , yes = ""] = right;
      const cutOff = await studio.run(right);
      expect(cutOff.causeCode).not.toBe("SUCCESS_COMPLETED");
      const writesBefore = drive.writes.length;
      const refused = await studio.run(
        right.map((item) => (item === description ? nextTime : item)),
      );
      expect(refused.causeCode).toBe("DOMAIN_DESCRIPTION_REFUSED");
      expect(refused.message.startsWith(opening)).toBe(true);
      expect(refused.message).toContain(
        "An earlier try already saved a written description",
      );
      expect(refused.message).toContain("this command kept nothing");
      expect(refused.message).toContain(`artifact promote plan ${artifact}`);
      expect(drive.writes).toHaveLength(writesBefore);
      const planned = await promotePlan(studio, nextTime);
      expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(planned).toMatchObject({ data: { description } });
      expect(planned.message).toContain(
        "An earlier try already saved a written description, so that one is used and yours is not.",
      );
      const finishCommand = withDescription
        ? right
        : ["artifact", "promote", artifact, "--yes", yes];
      const finished = await studio.run(finishCommand);
      expect(finished.causeCode).toBe("SUCCESS_COMPLETED");
      const names = [...drive.entries.values()].map(({ name }) => name);
      expect(names.filter((name) => name === "description.txt")).toHaveLength(
        1,
      );
      expect(names.filter((name) => name === "image.png")).toHaveLength(1);
      expect(names.filter((name) => /^[0-9a-f]{64}$/.test(name))).toHaveLength(
        1,
      );
    }
  });

  test("a save that stops part of the way gives the key message and how to go on, and the next try finishes one copy", async () => {
    const stops = [{ rateLimitPuts: 1 }, { findsBeforeError: 1 }];
    for (const script of stops) {
      const first = await waiting({ keepPort: new FakeKeep(script) });
      const right = await keepYes(first);
      const stopped = await first.run(right);
      expect(stopped.causeCode).toBe("DOMAIN_CHANGE_UNCONFIRMED");
      expect(stopped.message).toStartWith(opening);
      expect(stopped.message).toContain(
        "the same artifact promote command, with the same yes and written description",
      );
      const keepPort = new FakeKeep();
      const next = noteStudio({ keepPort, stateFolder: first.stateRoot });
      expect((await next.run(right)).causeCode).toBe("SUCCESS_COMPLETED");
      expect(keepPort.puts).toHaveLength(1);
    }
  });

  test("keep check finds the kept infographic whole", async () => {
    const studio = await waiting();
    await studio.run(await keepYes(studio));
    const checked = await studio.run(["keep", "check"]);
    expect(checked).toMatchObject({
      data: { entries: [{ artifact, state: "valid" }] },
    });
  });
});

describe("the real Keep folder", () => {
  const copyMadeBy = (madeBy?: "real" | "fake") =>
    keepCopyFor({
      kind: "infographic",
      artifact,
      bytes: new TextEncoder().encode("made-up picture"),
      sourceText: noteText,
      provenance: {},
      madeBy,
    });

  test("it refuses an infographic marked fake or not marked before any write, and keeps the same one marked real", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    for (const madeBy of ["fake", undefined] as const) {
      const copy = copyMadeBy(madeBy);
      expect(await keep.put(copy).catch(String)).toContain(
        "is not saved to your real Keep folder",
      );
    }
    expect(drive.writes).toEqual([]);
    const real = copyMadeBy("real");
    expect(real.contentHash).toBe(copyMadeBy("fake").contentHash);
    expect((await keep.put(real)).contentHash).toBe(real.contentHash);
  });

  test("approving a pretend picture is refused before anything is written, in Drive or in user state", async () => {
    const drive = new RecordedDrive();
    const studio = await waiting({ keepPort: driveKeep(drive) });
    const planned = await promotePlan(studio);
    expect(planned.message).toContain("a real Keep folder refuses it");
    const refused = await studio.run(await keepYes(studio));
    expect(refused.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(refused.message).toContain("A pretend Studio made this infographic");
    expect(drive.writes).toEqual([]);
    expect((await promotePlan(studio, nextTime)).data).toMatchObject({
      description: nextTime,
    });
  });
});

test("episode publish refuses an infographic", async () => {
  const studio = await waiting();
  await studio.run(await keepYes(studio));
  const refused = await studio.run([
    "episode",
    "publish",
    artifact,
    "--feed",
    "test",
  ]);
  expect(refused.causeCode).toBe("DOMAIN_ARTIFACT_NOT_AUDIO");
  expect(refused.message).toContain("is an infographic");
});

test("a saved record that does not say who made the picture, or when, is unreadable", async () => {
  const studio = await waiting();
  const path = join(studio.catalogue.root, `artifacts/${artifact}.json`);
  const good = readFileSync(path, "utf8");
  for (const [from, to] of [
    ['"madeBy": "fake"', '"madeBy": "nobody"'],
    ['"madeAt": "1970-01-01T00:00:00.000Z"', '"madeAt": "yesterday"'],
    ['"madeAt": "1970-01-01T00:00:00.000Z"', '"madeAt": "1970-01-01"'],
  ] as const) {
    expect(good).toContain(from);
    writeFileSync(path, good.replace(from, to));
    expect((await promotePlan(studio)).causeCode).toBe(
      "DOMAIN_STATE_UNREADABLE",
    );
  }
  writeFileSync(path, good);
  expect((await promotePlan(studio)).causeCode).toBe("SUCCESS_UNCHANGED");
});

test("a final infographic answers the Plan with its key message and picture, and has nothing to give up", async () => {
  const studio = await waiting();
  await studio.run(await keepYes(studio));
  const planned = await promotePlan(studio);
  expect(planned.causeCode).toBe("DOMAIN_INFOGRAPHIC_FINAL");
  expect(planned.message).toBe(
    `${opening} Picture: ${join(studio.catalogue.root, `artifacts/${artifact}.final.png`)}. It is final, and your Keep folder holds its copy. There is nothing more to do.`,
  );
  const gaveUp = await studio.run([
    "artifact",
    "promote",
    artifact,
    "--give-up",
  ]);
  expect(gaveUp.message).toContain("nothing to give up on");
});
