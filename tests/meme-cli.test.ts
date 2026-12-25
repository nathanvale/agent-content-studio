import { expect, test } from "bun:test";
import {
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { aSha256, madeUpConcept, textIn } from "./support/meme.ts";
import {
  createPictureBytes,
  decodePictureBytes,
} from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const cli = join(import.meta.dir, "../src/cli.ts");
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) =>
  new TextDecoder().decode(bytes);

type CliEnvelope = {
  readonly message: string;
  readonly result: {
    readonly causeCode: string;
    readonly transactionState: string;
    readonly data: unknown;
  };
};

function stringListIn(value: unknown, key: string): readonly string[] {
  const found: unknown = Reflect.get(Object(value), key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found.map(String);
}

function invokeJson(home: string, ...argv: readonly string[]) {
  const ran = Bun.spawnSync([process.execPath, cli, ...argv, "--json"], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: join(home, "state"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const stdout = ran.stdout.toString();
  const stderr = ran.stderr.toString();
  const raw: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(raw), "result");
  const envelope: CliEnvelope = {
    message: textIn(raw, "message"),
    result: {
      causeCode: textIn(result, "causeCode"),
      transactionState: textIn(result, "transactionState"),
      data: Reflect.get(Object(result), "data"),
    },
  };
  return { exitCode: ran.exitCode, stdout, stderr, envelope };
}

test("the released CLI takes a handed-in PNG from plan through waiting, cleaning, look and promote checks without a terminal", () => {
  const home = testFolder("meme-cli-");
  try {
    const why = "The umbrella is smaller than the crab";
    const concept = { ...madeUpConcept, why };
    writeFileSync(join(home, "concept.json"), JSON.stringify(concept));

    const planned = invokeJson(
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      "concept.json",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    );
    expect({ exitCode: planned.exitCode, stderr: planned.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(planned.envelope.result.causeCode).toBe("SUCCESS_UNCHANGED");
    const run = textIn(planned.envelope.result.data, "run");
    const expectedPath = join(
      home,
      "state",
      "agent-content-studio",
      "hand-in",
      `${run}.png`,
    );
    const fingerprint = textIn(planned.envelope.result.data, "fingerprint");
    const yesCommand = stringListIn(planned.envelope.result.data, "yesCommand");
    expect(planned.envelope.result.data).toEqual({
      run,
      caption: concept.caption,
      scene: concept.scene,
      finishedPrompt: concept.scene,
      size: concept.size,
      quality: "medium",
      archetypes: [{ name: "meme-image", version: 1 }],
      packs: [],
      style: null,
      items: [],
      references: [],
      joke: null,
      why,
      path: expectedPath,
      madeWith: "a drawing app",
      digitalSourceType: "digitalCreation",
      fingerprint: aSha256,
      cost: null,
      offLimits: { status: "not-set" },
      yesCommand,
    });
    expect(planned.envelope.message).toContain("Nothing will be sent");
    expect(existsSync(join(home, "state"))).toBe(false);
    expect(existsSync(join(home, "config"))).toBe(false);

    const waiting = invokeJson(home, ...yesCommand);
    expect(waiting.exitCode, `${waiting.stderr}${waiting.stdout}`).toBe(3);
    expect(waiting.envelope.result.causeCode).toBe("DOMAIN_IMAGE_WAITING");
    expect(waiting.envelope.message).toContain(expectedPath);
    expect(waiting.envelope.message).not.toContain("sent");
    expect(waiting.envelope.message).not.toContain("paid");
    expect(
      existsSync(join(home, "state", "agent-content-studio", "hand-in")),
    ).toBe(true);

    const lookedWaiting = invokeJson(home, "meme", "look", run);
    expect(
      lookedWaiting.exitCode,
      `${lookedWaiting.stderr}${lookedWaiting.stdout}`,
    ).toBe(0);
    expect(lookedWaiting.envelope.result.data).toMatchObject({
      run,
      state: "waiting",
      cost: null,
    });

    const otherFile = join(
      home,
      "state",
      "agent-content-studio",
      "hand-in",
      "other-crab.png",
    );
    writeFileSync(otherFile, "not for this run");
    const withOther = invokeJson(home, ...yesCommand);
    expect(withOther.exitCode, `${withOther.stderr}${withOther.stdout}`).toBe(
      3,
    );
    expect(withOther.envelope.result.causeCode).toBe("DOMAIN_IMAGE_WAITING");
    expect(withOther.envelope.message).toContain(
      `Other files in ${join(home, "state", "agent-content-studio", "hand-in")} were not used, because this Run reads only ${run}.png`,
    );
    expect(withOther.envelope.message).not.toContain("match no Run");
    expect(withOther.envelope.message).toContain(expectedPath);

    writeFileSync(expectedPath, "not a real png");
    const badPng = invokeJson(home, ...yesCommand);
    expect(badPng.exitCode, `${badPng.stderr}${badPng.stdout}`).toBe(3);
    expect(badPng.envelope.result.causeCode).toBe("DOMAIN_IMAGE_WAITING");

    rmSync(expectedPath);
    symlinkSync(otherFile, expectedPath);
    const linked = invokeJson(home, ...yesCommand);
    expect(linked.exitCode, `${linked.stderr}${linked.stdout}`).toBe(3);
    expect(linked.envelope.result.causeCode).toBe("DOMAIN_IMAGE_WAITING");
    rmSync(expectedPath);

    const planted = "made-up-harbour-33.8568S";
    const rawPng = createPictureBytes({
      width: 6,
      height: 5,
      colorType: 6,
      bitDepth: 8,
      interlace: 0,
      extraChunks: [
        { type: "eXIf", data: encode(`Exif\0\0${planted}-exif`) },
        { type: "tEXt", data: encode(`Comment\0${planted}-text`) },
        {
          type: "zTXt",
          data: new Uint8Array([
            ...encode("Comment\0"),
            0,
            ...deflateSync(encode(`${planted}-ztxt`)),
          ]),
        },
        { type: "iTXt", data: encode(`Comment\0\0\0\0\0${planted}-itxt`) },
        { type: "crAB", data: encode(`${planted}-unknown`) },
      ],
      afterZlib: encode(`${planted}-after-zlib`),
      afterIend: encode(`${planted}-after-iend`),
    });
    writeFileSync(expectedPath, rawPng);

    const made = invokeJson(home, ...yesCommand);
    expect({ exitCode: made.exitCode, stderr: made.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(made.envelope.result.causeCode).toBe("SUCCESS_COMPLETED");
    expect(made.envelope.message).not.toContain("sent");
    expect(made.envelope.message).not.toContain("cost");
    expect(made.envelope.message).not.toContain("drawn");
    expect(readFileSync(expectedPath)).toEqual(Buffer.from(rawPng));

    const previewPath = textIn(made.envelope.result.data, "image");
    const previewBytes = new Uint8Array(readFileSync(previewPath));
    expect(Buffer.from(previewBytes).toString("latin1")).not.toContain(planted);
    expect(decodePictureBytes(previewBytes).scanlines).toEqual(
      decodePictureBytes(rawPng).scanlines,
    );

    const lookedDone = invokeJson(home, "meme", "look", run);
    expect(
      lookedDone.exitCode,
      `${lookedDone.stderr}${lookedDone.stdout}`,
    ).toBe(0);
    expect(lookedDone.envelope.result.data).toMatchObject({
      run,
      state: "done",
      stage: "preview",
      cost: null,
      image: previewPath,
    });

    const promotePlanned = invokeJson(
      home,
      "artifact",
      "promote",
      "plan",
      `art-${run}`,
    );
    expect(
      promotePlanned.exitCode,
      `${promotePlanned.stderr}${promotePlanned.stdout}`,
    ).toBe(0);
    expect(promotePlanned.envelope.result.data).toMatchObject({
      artifact: `art-${run}`,
      image: previewPath,
      caption: concept.caption,
      scene: concept.scene,
      why,
      fingerprint: aSha256,
      provenance: {
        kind: "handed-in",
        conceptSha256: aSha256,
        madeWith: "a drawing app",
        digitalSourceType: "digitalCreation",
        askedBy: "me",
      },
    });
    expect(
      JSON.stringify(
        Reflect.get(Object(promotePlanned.envelope.result.data), "provenance"),
      ),
    ).not.toContain("studio");
    expect(
      JSON.stringify(
        Reflect.get(Object(promotePlanned.envelope.result.data), "provenance"),
      ),
    ).not.toContain("costUsCents");

    const noYes = invokeJson(home, "artifact", "promote", `art-${run}`);
    expect(noYes.exitCode, `${noYes.stderr}${noYes.stdout}`).toBe(3);
    expect(noYes.envelope.result.causeCode).toBe("DOMAIN_YES_MISMATCH");

    const wrongYes = invokeJson(
      home,
      "artifact",
      "promote",
      `art-${run}`,
      "--yes",
      "0".repeat(64),
    );
    expect(wrongYes.exitCode, `${wrongYes.stderr}${wrongYes.stdout}`).toBe(3);
    expect(wrongYes.envelope.result.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(fingerprint.length).toBe(64);
  } finally {
    rmSync(home, { recursive: true });
  }
}, 30_000);

test("studioCli with the hand-in Adapter and fake Keep approves and keeps the cleaned PNG and handed-in Provenance", async () => {
  const studio = skeleton({
    imageStudioPort: (stateRoot) =>
      new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
  });
  const why = "The crab brought an umbrella to a dry beach";
  const conceptPath = join(studio.home, "concept.json");
  writeFileSync(conceptPath, JSON.stringify({ ...madeUpConcept, why }));
  const plan = await studio.run([
    "meme",
    "make",
    "plan",
    "--concept",
    conceptPath,
    "--made-with",
    "a drawing app",
    "--source-type",
    "digitalCreation",
  ]);
  expect(plan.causeCode).toBe("SUCCESS_UNCHANGED");
  const run = textIn(plan.data, "run");
  const expectedPath = textIn(plan.data, "path");
  const yes = stringListIn(plan.data, "yesCommand");

  expect(await studio.run([...yes, "--asked-by", "sam-example"])).toMatchObject(
    {
      causeCode: "DOMAIN_IMAGE_WAITING",
    },
  );

  const planted = "made-up-cove-33.9000S";
  const rawPng = createPictureBytes({
    width: 5,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 1,
    extraChunks: [
      { type: "eXIf", data: encode(`Exif\0\0${planted}-exif`) },
      { type: "tEXt", data: encode(`Location\0${planted}-text`) },
      {
        type: "zTXt",
        data: new Uint8Array([
          ...encode("Location\0"),
          0,
          ...deflateSync(encode(`${planted}-ztxt`)),
        ]),
      },
      { type: "iTXt", data: encode(`Location\0\0\0\0\0${planted}-itxt`) },
      { type: "xTRA", data: encode(`${planted}-unknown`) },
    ],
    afterZlib: encode(`${planted}-after-zlib`),
    afterIend: encode(`${planted}-after-iend`),
  });
  writeFileSync(expectedPath, rawPng);

  const made = await studio.run([...yes, "--asked-by", "sam-example"]);
  expect(made.causeCode).toBe("SUCCESS_COMPLETED");
  const previewPath = textIn(made.data, "image");
  const previewBytes = new Uint8Array(readFileSync(previewPath));

  const promotePlan = await studio.run([
    "artifact",
    "promote",
    "plan",
    `art-${run}`,
  ]);
  expect(promotePlan.causeCode).toBe("SUCCESS_UNCHANGED");
  const promoteYes = stringListIn(promotePlan.data, "yesCommand");

  const promoted = await studio.run(promoteYes);
  expect(promoted.causeCode).toBe("SUCCESS_COMPLETED");
  const [copy, ...extra] = studio.fakes.keep.puts;
  expect(extra).toEqual([]);
  const files = new Map(
    copy?.files.map((file) => [file.path, file.bytes] as const),
  );
  const keptImage = files.get("data/image.png") ?? new Uint8Array();
  expect(keptImage).toEqual(previewBytes);
  expect(Buffer.from(keptImage).toString("latin1")).not.toContain(planted);
  expect(decodePictureBytes(keptImage).scanlines).toEqual(
    decodePictureBytes(rawPng).scanlines,
  );
  expect(JSON.parse(decode(files.get("data/provenance.json")))).toEqual({
    kind: "handed-in",
    conceptSha256: aSha256,
    finishedPrompt: madeUpConcept.scene,
    madeWith: "a drawing app",
    digitalSourceType: "digitalCreation",
    askedBy: "sam-example",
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
  expect(decode(files.get("data/concept.json"))).toContain(why);
});
