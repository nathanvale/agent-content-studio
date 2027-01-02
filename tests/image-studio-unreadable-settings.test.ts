import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  imageStudioFor,
  openAiInfographicStudioFor,
} from "../src/commands/image-studio-wiring.ts";
import { madeUpConcept } from "./support/meme.ts";
import { madeUpOutline, noteText } from "./support/infographic.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

describe("a damaged settings.json refuses instead of falling back to handed-in pictures", () => {
  test("absent file or readable file without picture-program means handed-in; trailing comma means missing", () => {
    const stateRoot = testFolder("acs-wiring-bad-settings-");
    folders.push(stateRoot);

    expect(imageStudioFor(stateRoot, null)).toMatchObject({
      kind: "ready",
      port: { capabilities: { kind: "hand-in" } },
    });

    writeFileSync(join(stateRoot, "settings.json"), JSON.stringify({}));
    expect(imageStudioFor(stateRoot, null)).toMatchObject({
      kind: "ready",
      port: { capabilities: { kind: "hand-in" } },
    });

    writeFileSync(
      join(stateRoot, "settings.json"),
      '{ "picture-program": "/a/system/picture-program", }',
    );
    const damaged = imageStudioFor(stateRoot, null);
    expect(damaged.kind).toBe("missing");
    expect(damaged.kind === "missing" ? damaged.cause : "").toContain(
      "settings.json",
    );
  });

  test("meme make plan and infographic make plan name settings.json, never ask for --made-with, and give the updated repair", async () => {
    const cli = skeleton({
      imageStudioAdapter: (stateRoot) => {
        mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(stateRoot, "settings.json"),
          '{ "picture-program": "/a/system/picture-program", }',
        );
        return imageStudioFor(stateRoot, null);
      },
      openAiInfographicStudio: (stateRoot) =>
        openAiInfographicStudioFor(stateRoot, null),
    });
    folders.push(cli.home);

    const concept = join(cli.home, "concept.json");
    writeFileSync(concept, JSON.stringify(madeUpConcept));
    const memePlan = await cli.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
    ]);
    expect(memePlan.causeCode).toBe("DOMAIN_ADAPTER_MISSING");
    expect(memePlan.message).toContain("settings.json");
    expect(memePlan.message).not.toContain("--made-with");
    expect(memePlan.repairAction).toContain("Do what the message names");
    expect(memePlan.repairAction).toContain(
      "use another release only when it says the Adapter is missing",
    );

    writeFileSync(join(cli.home, "note.md"), noteText);
    writeFileSync(
      join(cli.home, "outline.json"),
      JSON.stringify(madeUpOutline),
    );
    const infoPlan = await cli.run([
      "infographic",
      "make",
      "plan",
      "--studio",
      "openai",
      "--source",
      "note.md",
      "--outline",
      "outline.json",
    ]);
    expect(infoPlan.causeCode).toBe("DOMAIN_ADAPTER_MISSING");
    expect(infoPlan.message).toContain("settings.json");
    expect(infoPlan.repairAction).toContain("Do what the message names");
    expect(infoPlan.repairAction).toContain(
      "use another release only when it says the Adapter is missing",
    );
  });
});
