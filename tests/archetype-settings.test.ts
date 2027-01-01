import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../src/artifact/rules.ts";
import type { ImageRequest } from "../src/concept/rules.ts";
import type { ImageStudioPort, ImageYes } from "../src/shared/ports.ts";
import {
  FakeImageStudio,
  noClearAnswer,
} from "./support/fakes/image-studio.ts";
import {
  fieldIn,
  listIn,
  madeUpConcept,
  planMeme,
  setTestSpendingCap,
  textIn,
  writeConcept,
  yesCommandIn,
} from "./support/meme.ts";
import { privateFolderWith, raincoatConcept } from "./support/private-packs.ts";
import { skeleton } from "./support/skeleton.ts";

function writeSettings(stateRoot: string, value: unknown): string {
  mkdirSync(stateRoot, { recursive: true });
  const file = join(stateRoot, "settings.json");
  writeFileSync(
    file,
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
  return file;
}

function stripArchetypeFlag(command: readonly string[]): readonly string[] {
  const without: string[] = [];
  for (let index = 0; index < command.length; index += 1) {
    if (command[index] === "--archetype") {
      index += 1;
      continue;
    }
    const part = command[index];
    if (part !== undefined) without.push(part);
  }
  return without;
}

function inDoubtThenDoneStudio(): {
  readonly port: ImageStudioPort;
  readonly inner: FakeImageStudio;
  revealDone: boolean;
} {
  const inner = new FakeImageStudio();
  let revealDone = false;
  const port: ImageStudioPort = {
    capabilities: inner.capabilities,
    look: (run: RunKey) =>
      revealDone ? inner.look(run) : Promise.resolve(noClearAnswer),
    hasRunFolder: (run: RunKey) => inner.hasRunFolder(run),
    busy: () => inner.busy(),
    remove: (run: RunKey) => inner.remove(run),
    draw: async (request: ImageRequest, yes: ImageYes, signal: AbortSignal) => {
      if (revealDone) return inner.draw(request, yes, signal);
      await inner.draw(request, yes, signal);
      return noClearAnswer;
    },
  };
  return {
    port,
    inner,
    get revealDone() {
      return revealDone;
    },
    set revealDone(next: boolean) {
      revealDone = next;
    },
  };
}

const beachConcept = {
  caption: "Low tide, high hopes",
  scene: "A crab holds an umbrella on a wide beach.",
  size: "1024x1536",
  items: {
    characters: ["crab"],
    props: ["beach-umbrella"],
  },
} as const;

describe("Rule 2, 3, 4: default-archetype Setting on meme make plan", () => {
  test("positive control: default-archetype changes the Plan, adds message and defaultArchetype, and puts --archetype in yesCommand", async () => {
    const plainStudio = skeleton();
    const plain = await planMeme(plainStudio, madeUpConcept);
    expect(plain.plan.message).not.toContain("default-archetype");
    expect(fieldIn(plain.plan.data, "defaultArchetype")).toBeUndefined();
    expect(plain.yes).not.toContain("--archetype");

    const defaultStudio = skeleton();
    writeSettings(defaultStudio.stateRoot, {
      "default-archetype": "beach-ink",
    });
    const planned = await planMeme(defaultStudio, madeUpConcept);
    expect(planned.plan.message).toContain(
      "Archetype beach-ink comes from your default-archetype Setting.",
    );
    expect(fieldIn(planned.plan.data, "defaultArchetype")).toBe("beach-ink");
    expect(fieldIn(planned.plan.data, "archetypes")).toEqual([
      { name: "beach-ink", version: 1 },
    ]);
    expect(fieldIn(planned.plan.data, "finishedPrompt")).not.toBe(
      fieldIn(plain.plan.data, "finishedPrompt"),
    );
    expect(planned.yes).toContain("--archetype");
    expect(planned.yes[planned.yes.indexOf("--archetype") + 1]).toBe(
      "beach-ink",
    );
  });

  test("multi-Concept Plan carries defaultArchetype on each choice and puts --archetype in each yesCommand", async () => {
    const studio = skeleton();
    writeSettings(studio.stateRoot, { "default-archetype": "beach-ink" });
    const firstPath = join(studio.home, "c1.json");
    const secondPath = join(studio.home, "c2.json");
    writeFileSync(firstPath, JSON.stringify(madeUpConcept));
    writeFileSync(
      secondPath,
      JSON.stringify({ ...madeUpConcept, caption: "High tide", new: true }),
    );
    const plan = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      firstPath,
      "--concept",
      secondPath,
    ]);
    expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
    expect(plan.message).toContain(
      "Archetype beach-ink comes from your default-archetype Setting.",
    );
    const choices = listIn(plan.data, "choices");
    expect(choices).toHaveLength(2);
    for (const choice of choices) {
      expect(fieldIn(choice, "defaultArchetype")).toBe("beach-ink");
      const command = yesCommandIn(choice, "choice");
      expect(command).toContain("--archetype");
      expect(command[command.indexOf("--archetype") + 1]).toBe("beach-ink");
    }
  });

  test("explicit --archetype ignores default-archetype even when invalid, keeps output byte-identical, and supports multiple flags", async () => {
    const cleanStudio = skeleton();
    const baseline = await planMeme(cleanStudio, madeUpConcept, [
      "--archetype",
      "beach-paper",
    ]);

    const invalidStudio = skeleton();
    writeSettings(invalidStudio.stateRoot, { "default-archetype": 123 });
    const overridden = await planMeme(invalidStudio, madeUpConcept, [
      "--archetype",
      "beach-paper",
    ]);
    expect(overridden.plan.message).toBe(baseline.plan.message);
    expect(fieldIn(overridden.plan.data, "defaultArchetype")).toBeUndefined();
    expect(overridden.plan.message).not.toContain("default-archetype");

    const multiConcept = {
      caption: "Low tide, high hopes.",
      scene: "A crab holds an umbrella on a wide beach.",
      size: "1024x1536",
      why: "Dry understatement.",
      joke: {
        claims: "The crab is relaxed.",
        shows: "A tiny umbrella in a gale.",
        target: ["situation"],
        benign: "Only the umbrella suffers.",
      },
    };
    const multi = await planMeme(invalidStudio, multiConcept, [
      "--archetype",
      "beach-ink",
      "--archetype",
      "dry-wit",
    ]);
    expect(fieldIn(multi.plan.data, "archetypes")).toEqual([
      { name: "beach-ink", version: 1 },
      { name: "dry-wit", version: 1 },
    ]);
    expect(fieldIn(multi.plan.data, "defaultArchetype")).toBeUndefined();
  });

  test("a private-folder Archetype may be used as default-archetype", async () => {
    const studio = skeleton({ privateFolder: privateFolderWith() });
    writeSettings(studio.stateRoot, { "default-archetype": "raincoat-ink" });
    const planned = await planMeme(studio, raincoatConcept);
    expect(planned.plan.message).toContain(
      "Archetype raincoat-ink comes from your default-archetype Setting.",
    );
    expect(fieldIn(planned.plan.data, "defaultArchetype")).toBe("raincoat-ink");
    expect(planned.yes).toContain("--archetype");
    expect(planned.yes[planned.yes.indexOf("--archetype") + 1]).toBe(
      "raincoat-ink",
    );
  });
});

describe("Rule 1, 5: generated invalid Setting checks and unknown Archetype refusal", () => {
  test("every invalid default-archetype class refuses meme make plan with DOMAIN_ARCHETYPE_INVALID", async () => {
    const invalidValues: readonly {
      readonly label: string;
      readonly value: unknown;
    }[] = [
      { label: "number", value: 42 },
      { label: "boolean", value: true },
      { label: "null", value: null },
      { label: "list", value: ["beach-ink"] },
      { label: "object", value: { name: "beach-ink" } },
      { label: "empty string", value: "" },
      { label: "whitespace only", value: "   " },
      { label: "65 characters (over 64 limit)", value: "a".repeat(65) },
      { label: "newline control character", value: "beach-ink\n" },
      { label: "tab control character", value: "beach\tink" },
      { label: "null control character", value: "beach\u0000ink" },
      { label: "escape control character", value: "beach\u001bink" },
      { label: "DEL control character", value: "beach\u007fink" },
      { label: "line separator control character", value: "beach\u2028ink" },
    ];
    for (const entry of invalidValues) {
      const studio = skeleton();
      writeSettings(studio.stateRoot, { "default-archetype": entry.value });
      const path = writeConcept(studio, madeUpConcept);
      const result = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
      ]);
      expect(result.causeCode, entry.label).toBe("DOMAIN_ARCHETYPE_INVALID");
      expect(result.message, entry.label).toContain("default-archetype");
      expect(result.message, entry.label).toContain("settings.json");
      expect(result.message, entry.label).toContain("--archetype");
    }
  });

  test("a 64-character name passes shape validation and reaches unknown Archetype refusal naming default-archetype", async () => {
    const studio = skeleton();
    const sixtyFour = "a".repeat(64);
    writeSettings(studio.stateRoot, { "default-archetype": sixtyFour });
    const path = writeConcept(studio, madeUpConcept);
    const result = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(result.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(result.message).toContain(`Unknown Archetype "${sixtyFour}"`);
    expect(result.message).toContain("default-archetype");
  });

  test("an unknown Archetype name or name@version refuses with unknown Archetype plus default-archetype Setting source", async () => {
    for (const badName of ["no-such-archetype", "beach-ink@1"]) {
      const studio = skeleton();
      writeSettings(studio.stateRoot, { "default-archetype": badName });
      const path = writeConcept(studio, madeUpConcept);
      const result = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
      ]);
      expect(result.causeCode, badName).toBe("DOMAIN_ARCHETYPE_INVALID");
      expect(result.message, badName).toContain(
        `Unknown Archetype "${badName}"`,
      );
      expect(result.message, badName).toContain("default-archetype");
    }
  });
});

describe("Rule 6: unreadable or non-object settings.json does not refuse meme make plan", () => {
  test("invalid JSON, non-object JSON, symlink, and unreadable file still plan plain with a default-archetype note", async () => {
    const cases: readonly {
      readonly label: string;
      readonly prepare: (stateRoot: string) => void;
    }[] = [
      {
        label: "invalid JSON",
        prepare: (root) => {
          writeSettings(root, "{broken");
        },
      },
      {
        label: "non-object JSON",
        prepare: (root) => {
          writeSettings(root, "[]\n");
        },
      },
      {
        label: "symbolic link",
        prepare: (root) => {
          mkdirSync(root, { recursive: true });
          const target = join(root, "other.json");
          writeFileSync(target, '{"default-archetype":"beach-ink"}\n');
          symlinkSync(target, join(root, "settings.json"));
        },
      },
      {
        label: "unreadable permissions",
        prepare: (root) => {
          const file = writeSettings(root, {
            "default-archetype": "beach-ink",
          });
          chmodSync(file, 0o000);
        },
      },
    ];
    for (const entry of cases) {
      const studio = skeleton();
      entry.prepare(studio.stateRoot);
      const { plan } = await planMeme(studio, madeUpConcept);
      expect(plan.causeCode, entry.label).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(plan.data, "archetypes"), entry.label).toEqual([
        { name: "meme-image", version: 1 },
      ]);
      expect(
        fieldIn(plan.data, "defaultArchetype"),
        entry.label,
      ).toBeUndefined();
      expect(plan.message, entry.label).toContain("default-archetype");
      expect(plan.message, entry.label).toContain("could not be read");
    }
  });
});

describe("Rule 7: meme make tries plain first, then default-archetype Setting", () => {
  test("in-doubt plain Run still finishes after default-archetype is added (valid or unknown), sending no second request", async () => {
    for (const addedDefault of ["beach-ink", "no-such-archetype"]) {
      const scripted = inDoubtThenDoneStudio();
      const studio = skeleton({ imageStudioPort: () => scripted.port });
      await setTestSpendingCap(studio.stateRoot);
      const { run, yes } = await planMeme(studio, madeUpConcept);
      expect(yes).not.toContain("--archetype");

      const first = await studio.run(yes);
      expect(first.causeCode, addedDefault).toBe("DOMAIN_IMAGE_IN_DOUBT");
      expect(scripted.inner.sent, addedDefault).toHaveLength(1);

      writeSettings(studio.stateRoot, { "default-archetype": addedDefault });
      scripted.revealDone = true;

      const second = await studio.run(yes);
      expect(second.causeCode, second.message).toBe("SUCCESS_COMPLETED");
      expect(textIn(second.data, "run"), addedDefault).toBe(run);
      expect(scripted.inner.sent, addedDefault).toHaveLength(1);
    }
  });

  test("Plan from Setting works with yesCommand and with --archetype left out; changing Setting breaks bare command but yesCommand still works", async () => {
    const studio1 = skeleton();
    await setTestSpendingCap(studio1.stateRoot);
    writeSettings(studio1.stateRoot, { "default-archetype": "beach-ink" });
    const plan1 = await planMeme(studio1, beachConcept);
    const made1 = await studio1.run(plan1.yes);
    expect(made1.causeCode, made1.message).toBe("SUCCESS_COMPLETED");

    const studio2 = skeleton();
    await setTestSpendingCap(studio2.stateRoot);
    writeSettings(studio2.stateRoot, { "default-archetype": "beach-ink" });
    const plan2 = await planMeme(studio2, beachConcept);
    const bareCommand2 = stripArchetypeFlag(plan2.yes);
    expect(bareCommand2).not.toContain("--archetype");
    const made2 = await studio2.run(bareCommand2);
    expect(made2.causeCode, made2.message).toBe("SUCCESS_COMPLETED");
    expect(studio2.fakes.imageStudio.sent).toHaveLength(1);
    expect(studio2.fakes.imageStudio.sent[0]?.prompt).toBe(
      studio1.fakes.imageStudio.sent[0]?.prompt,
    );
    expect(textIn(made2.data, "run")).toBe(plan2.run);

    const studio3 = skeleton();
    await setTestSpendingCap(studio3.stateRoot);
    writeSettings(studio3.stateRoot, { "default-archetype": "beach-ink" });
    const plan3 = await planMeme(studio3, beachConcept);
    const bareCommand3 = stripArchetypeFlag(plan3.yes);

    writeSettings(studio3.stateRoot, { "default-archetype": "beach-paper" });
    const refusedBare = await studio3.run(bareCommand3);
    expect(refusedBare.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(studio3.fakes.imageStudio.sent).toHaveLength(0);

    const acceptedYes = await studio3.run(plan3.yes);
    expect(acceptedYes.causeCode, acceptedYes.message).toBe(
      "SUCCESS_COMPLETED",
    );
    expect(studio3.fakes.imageStudio.sent).toHaveLength(1);
  });

  test("meme make with no --archetype and mismatched yes appends cause and repair when Setting is invalid or unread", async () => {
    const invalidStudio = skeleton();
    await setTestSpendingCap(invalidStudio.stateRoot);
    const planInvalid = await planMeme(invalidStudio, madeUpConcept, [
      "--archetype",
      "beach-ink",
    ]);
    writeSettings(invalidStudio.stateRoot, { "default-archetype": 99 });
    const refusedInvalid = await invalidStudio.run(
      stripArchetypeFlag(planInvalid.yes),
    );
    expect(refusedInvalid.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(refusedInvalid.message).toContain("default-archetype");
    expect(refusedInvalid.message).toContain("settings.json");
    expect(invalidStudio.fakes.imageStudio.sent).toHaveLength(0);

    const unreadStudio = skeleton();
    await setTestSpendingCap(unreadStudio.stateRoot);
    const planUnread = await planMeme(unreadStudio, madeUpConcept, [
      "--archetype",
      "beach-ink",
    ]);
    writeSettings(unreadStudio.stateRoot, "{broken");
    const refusedUnread = await unreadStudio.run(
      stripArchetypeFlag(planUnread.yes),
    );
    expect(refusedUnread.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(refusedUnread.message).toContain("default-archetype");
    expect(refusedUnread.message).toContain("settings.json");
    expect(unreadStudio.fakes.imageStudio.sent).toHaveLength(0);
  });
});

describe("Rule 8: --archetype help summaries mention default-archetype on meme make plan and meme make, not meme brief", () => {
  test("help text for meme make plan and meme make mentions default-archetype; meme brief does not", async () => {
    const studio = skeleton();
    const planHelp = await studio.run(["meme", "make", "plan", "--help"]);
    const makeHelp = await studio.run(["meme", "make", "--help"]);
    const briefHelp = await studio.run(["meme", "brief", "--help"]);

    expect(JSON.stringify(planHelp)).toContain("default-archetype");
    expect(JSON.stringify(makeHelp)).toContain("default-archetype");
    expect(JSON.stringify(briefHelp)).not.toContain("default-archetype");
  });
});
