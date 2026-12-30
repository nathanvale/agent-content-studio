import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { keepInspectFor } from "../src/commands/preflight.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import type { Ports } from "../src/shared/ports.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { listIn, stringListIn, textIn } from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const madeUpAccount = "made-up@example.com";

function driveKeep(drive: RecordedDrive, folder = keepFolder): DriveKeep {
  return new DriveKeep({
    folder,
    account: { ok: true, value: madeUpAccount },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

async function stripSavedPlace(
  catalogue: Catalogue,
  rawKey: string,
): Promise<string> {
  const parsed = ArtifactKey.parse(rawKey);
  if (!parsed.ok) throw new Error(parsed.cause);
  const loaded = catalogue.artifact(parsed.value);
  if (loaded.kind !== "found" || loaded.value.kept === null)
    throw new Error(`Expected final kept record for ${rawKey}`);
  const savedPlace = loaded.value.kept.place ?? "";
  await catalogue.writeArtifact({
    ...loaded.value,
    kept: {
      name: loaded.value.kept.name,
      contentHash: loaded.value.kept.contentHash,
    },
  });
  return savedPlace;
}

describe("keep record promises E1 and E2", () => {
  test("E1 and E2: keep record refuses wrong yes or changed list, records found places for multiple artifacts, and never replaces a saved ID", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key1 = await makePreview(studio, "run-e1");
      const key2 = await makePreview(studio, "run-e2");
      const key3 = await makePreview(studio, "run-e3");
      for (const key of [key1, key2, key3]) {
        expect(await studio.run(["artifact", "promote", key])).toMatchObject({
          causeCode: "SUCCESS_COMPLETED",
        });
      }
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const place1 = await stripSavedPlace(catalogue, key1);
      const place2 = await stripSavedPlace(catalogue, key2);
      const parsed3 = ArtifactKey.parse(key3);
      if (!parsed3.ok) throw new Error(parsed3.cause);
      const original3 = catalogue.artifact(parsed3.value);
      if (original3.kind !== "found" || original3.value.kept === null)
        throw new Error("Expected key3");
      const saved3 = original3.value.kept.place;
      expect(saved3).toBeDefined();

      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const toRecord = listIn(checked.data, "toRecord");
      const fingerprint = textIn(checked.data, "fingerprint");
      const yesCommand = stringListIn(checked.data, "yesCommand");
      expect(toRecord.map((entry) => textIn(entry, "artifact"))).toEqual([
        key1,
        key2,
      ]);
      expect(yesCommand).toEqual(["keep", "record", "--yes", fingerprint]);

      const wrongYes = await studio.run(["keep", "record", "--yes", "wrong"]);
      expect(wrongYes).toMatchObject({ causeCode: "DOMAIN_YES_MISMATCH" });
      const parsed1 = ArtifactKey.parse(key1);
      if (!parsed1.ok) throw new Error(parsed1.cause);
      const afterWrong = catalogue.artifact(parsed1.value);
      expect(
        afterWrong.kind === "found" && afterWrong.value.kept?.place,
      ).toBeUndefined();

      const writesBefore = drive.writes.length;
      const recorded = await studio.run([...yesCommand]);
      expect(recorded).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      expect(drive.writes.length).toBe(writesBefore);

      const loaded1 = catalogue.artifact(parsed1.value);
      const parsed2 = ArtifactKey.parse(key2);
      if (!parsed2.ok) throw new Error(parsed2.cause);
      const loaded2 = catalogue.artifact(parsed2.value);
      const loaded3 = catalogue.artifact(parsed3.value);
      expect(loaded1.kind === "found" && loaded1.value.kept?.place).toBe(
        place1,
      );
      expect(loaded2.kind === "found" && loaded2.value.kept?.place).toBe(
        place2,
      );
      expect(loaded3.kind === "found" && loaded3.value.kept?.place).toBe(
        saved3,
      );

      const secondRun = await studio.run([...yesCommand]);
      expect(secondRun).toMatchObject({ causeCode: "DOMAIN_YES_MISMATCH" });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("per-run Keep adapter in keep check and keep record uses inspect only and refuses writes", async () => {
    const drive = new RecordedDrive();
    let inspected = 0;
    let corruptAfterCheck: string | null = null;
    const sampleRequest = {
      executable: boundary.path("/made-up/gog"),
      args: [],
      timeoutMilliseconds: 1000,
      outputLimitBytes: 1024,
      shutdownMilliseconds: 100,
    };
    const perRun = (): Ports["keep"] => ({
      kind: "per-run",
      module: "test-per-run",
      settings: () => [],
      make: (programs) => {
        const inner = driveKeep(drive);
        return {
          ok: true,
          value: {
            capabilities: inner.capabilities,
            keepFolder: inner.keepFolder,
            ready: (folder?: string) => inner.ready(folder),
            put: (copy, folder) => inner.put(copy, folder),
            find: (copy) => inner.find(copy),
            check: async (target) => {
              inspected += 1;
              await programs.inspect(sampleRequest).catch(() => undefined);
              const answer = await inner.check(target);
              if (corruptAfterCheck !== null) {
                writeFileSync(corruptAfterCheck, "{broken");
                corruptAfterCheck = null;
              }
              return answer;
            },
            bin: (target) => inner.bin(target),
          },
        };
      },
    });
    let writeRejected = false;
    const direct = keepInspectFor(
      {
        kind: "per-run",
        module: "test-per-run",
        settings: () => [],
        make: (programs) => {
          programs.write(sampleRequest).catch(() => {
            writeRejected = true;
          });
          return { ok: true, value: driveKeep(drive) };
        },
      },
      () =>
        Promise.resolve({
          kind: "not-started",
          program: "/made-up/gog",
          code: "ENOENT",
          message: "test",
        }),
    );
    await Promise.resolve();
    expect(direct.ok).toBe(true);
    expect(writeRejected).toBe(true);

    const studio = skeleton({ keepAdapter: perRun });
    try {
      const key = await makePreview(studio, "run-per-run");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      await stripSavedPlace(catalogue, key);
      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const yesCommand = stringListIn(checked.data, "yesCommand");
      expect(await studio.run([...yesCommand])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      expect(inspected).toBeGreaterThanOrEqual(2);

      const key2 = await makePreview(studio, "run-corrupt-lock");
      expect(await studio.run(["artifact", "promote", key2])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      await stripSavedPlace(catalogue, key2);
      const checked2 = await studio.run(["keep", "check"]);
      const yes2 = stringListIn(checked2.data, "yesCommand");
      corruptAfterCheck = join(
        studio.stateRoot,
        "catalogue",
        "artifacts",
        `${key2}.json`,
      );
      expect(await studio.run([...yes2])).toMatchObject({
        causeCode: "DOMAIN_STATE_UNREADABLE",
      });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
