import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { credentialsChecksFor } from "../src/commands/credentials-checks.ts";
import {
  imageStudioFor,
  missingCredentialsProblem,
  openAiInfographicStudioFor,
} from "../src/commands/image-studio-wiring.ts";
import { findCredentials } from "../src/commands/program-find.ts";
import {
  fieldIn,
  madeUpConcept,
  planMeme,
  samplePng,
  setTestSpendingCap,
  stringListIn,
} from "./support/meme.ts";
import { madeUpOutline, noteText } from "./support/infographic.ts";
import {
  never,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { pictureProgramTestEntryPath } from "./support/picture-program-test-entry.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const folders: string[] = [];
const program = "/a/system/folder/picture-program";
const madeUpKey = "made-up-image-key";
const picture = samplePng(4);

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function makeExecutable(folder: string, name: string): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

describe("findCredentials looks on PATH, then in the other folder", () => {
  test("returns the PATH match first, falls back to otherFolder, or returns null", () => {
    const root = testFolder("acs-wiring-creds-");
    folders.push(root);
    const pathBin = join(root, "path-bin");
    const otherBin = join(root, "other-bin");
    const emptyBin = join(root, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });

    const otherCreds = makeExecutable(otherBin, "credentials");
    expect(findCredentials(emptyBin, otherBin)).toBe(otherCreds);
    expect(findCredentials(undefined, otherBin)).toBe(otherCreds);
    expect(findCredentials(emptyBin, emptyBin)).toBeNull();
    expect(findCredentials(undefined, emptyBin)).toBeNull();

    const pathCreds = makeExecutable(pathBin, "credentials");
    expect(findCredentials(pathBin, otherBin)).toBe(pathCreds);
  });
});

describe("missing credentials surfaces before the yes, while look, collect and remove still work", () => {
  test("imageStudioFor and openAiInfographicStudioFor stay ready with drawProblem, and runProgram refuses missing credentials vs missing start separately", async () => {
    const stateRoot = testFolder("acs-wiring-studio-");
    folders.push(stateRoot);
    writeFileSync(
      join(stateRoot, "settings.json"),
      JSON.stringify({ "picture-program": program }),
    );
    const imageAdapter = imageStudioFor(stateRoot, null);
    expect(imageAdapter.kind).toBe("ready");
    if (imageAdapter.kind !== "ready") return;
    expect(imageAdapter.port.drawProblem).toEqual(missingCredentialsProblem);

    const infoAdapter = openAiInfographicStudioFor(stateRoot, null);
    expect(infoAdapter.kind).toBe("ready");
    if (infoAdapter.kind !== "ready") return;
    expect(infoAdapter.port.drawProblem).toEqual(missingCredentialsProblem);

    const request = pictureRequestFor("run-no-creds-1");
    const missingCreds = await imageAdapter.port.draw(
      request,
      yesForRequest(request),
      never,
    );
    expect(missingCreds).toMatchObject({
      kind: "refused",
      cause: missingCredentialsProblem.cause,
      repair: missingCredentialsProblem.repair,
    });

    const withCreds = imageStudioFor(stateRoot, "/a/bin/credentials");
    expect(withCreds.kind).toBe("ready");
    if (withCreds.kind !== "ready") return;
    expect(withCreds.port.drawProblem).toBeNull();

    const noStartRequest = pictureRequestFor("run-no-start-1");
    const noStart = await withCreds.port.draw(
      noStartRequest,
      yesForRequest(noStartRequest),
      never,
    );
    expect(noStart.kind).toBe("refused");
    if (noStart.kind !== "refused") return;
    expect(noStart.cause).toContain("way to start the credentials program");
    expect(noStart.cause).not.toContain("could not be found");
  });

  test("meme make plan (single and multiple) and infographic make plan warn about drawProblem and still return yesCommand", async () => {
    const cli = skeleton({
      imageStudioPort: (stateRoot) => {
        mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({ "picture-program": program }),
        );
        const made = imageStudioFor(stateRoot, null);
        if (made.kind !== "ready") throw new Error("expected ready");
        return made.port;
      },
      openAiInfographicStudio: (stateRoot) => {
        mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({ "picture-program": program }),
        );
        return openAiInfographicStudioFor(stateRoot, null);
      },
    });
    folders.push(cli.home);
    await setTestSpendingCap(cli.stateRoot);

    const single = await planMeme(cli);
    expect(single.plan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(single.plan.message).toContain(
      `This picture cannot be drawn yet. ${missingCredentialsProblem.cause}. ${missingCredentialsProblem.repair}.`,
    );
    expect(fieldIn(single.plan.data, "drawProblem")).toEqual(
      missingCredentialsProblem,
    );
    expect(single.yes.length).toBeGreaterThan(0);

    const conceptA = join(cli.home, "a.json");
    const conceptB = join(cli.home, "b.json");
    writeFileSync(
      conceptA,
      JSON.stringify({ ...madeUpConcept, caption: "One" }),
    );
    writeFileSync(
      conceptB,
      JSON.stringify({ ...madeUpConcept, caption: "Two", new: true }),
    );
    const multi = await cli.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptA,
      "--concept",
      conceptB,
    ]);
    expect(multi.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(multi.message).toContain(
      `This picture cannot be drawn yet. ${missingCredentialsProblem.cause}. ${missingCredentialsProblem.repair}.`,
    );
    expect(fieldIn(multi.data, "drawProblem")).toEqual(
      missingCredentialsProblem,
    );

    writeFileSync(join(cli.home, "note.md"), noteText);
    writeFileSync(
      join(cli.home, "outline.json"),
      JSON.stringify(madeUpOutline),
    );
    const info = await cli.run([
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
    expect(info.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(info.message).toContain(
      `This picture cannot be drawn yet. ${missingCredentialsProblem.cause}. ${missingCredentialsProblem.repair}.`,
    );
    expect(fieldIn(info.data, "drawProblem")).toEqual(
      missingCredentialsProblem,
    );
    expect(stringListIn(info.data, "yesCommand").length).toBeGreaterThan(0);
  });

  test("collecting, looking at, and removing an already-drawn picture still work with no credentials program", async () => {
    const folder = testFolder("acs-wiring-drawn-");
    folders.push(folder);
    const credentials = join(folder, "credentials");
    const network = join(folder, "network");
    mkdirSync(network);
    writeFileSync(
      join(network, "plan.json"),
      JSON.stringify({
        expectedKey: madeUpKey,
        steps: [
          {
            kind: "response",
            status: 200,
            bodyText: JSON.stringify({
              data: [{ b64_json: Buffer.from(picture).toString("base64") }],
            }),
          },
        ],
      }),
    );
    let credentialsPath: string | null = credentials;
    const cli = skeleton({
      imageStudioPort: (stateRoot) => {
        mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({ "picture-program": program }),
        );
        const made = imageStudioFor(stateRoot, credentialsPath);
        if (made.kind !== "ready") throw new Error("expected ready");
        return made.port;
      },
    });
    folders.push(cli.home);
    const pictures = join(cli.stateRoot, "pictures");
    writeFileSync(
      credentials,
      [
        "#!/bin/sh",
        `cd '${pictures}' && env -i HOME="$HOME" OPENAI_API_KEY='${madeUpKey}' '${process.execPath}' '${pictureProgramTestEntryPath}' '${network}'`,
        `printf '%s' '{"message":"ok","result":{"causeCode":"SUCCESS_COMPLETED"}}'`,
      ].join("\n"),
    );
    chmodSync(credentials, 0o755);
    await setTestSpendingCap(cli.stateRoot);

    const planned = await planMeme(cli);
    const made = await cli.run(planned.yes);
    expect(made.causeCode).toBe("SUCCESS_COMPLETED");

    const runId = "run-test-1";
    const runFolder = join(pictures, runId);
    expect(existsSync(runFolder)).toBe(true);

    credentialsPath = null;

    const looked = await cli.run(["meme", "look", runId]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");

    const removePlan = await cli.run(["meme", "remove", "plan", runId]);
    expect(removePlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const removed = await cli.run(stringListIn(removePlan.data, "yesCommand"));
    expect(removed.causeCode).toBe("SUCCESS_COMPLETED");
    expect(existsSync(runFolder)).toBe(false);

    credentialsPath = credentials;
    const planned2 = await planMeme(cli);
    const request2 = pictureRequestFor("run-test-2");
    writeFileSync(
      join(network, "plan.json"),
      JSON.stringify({
        expectedKey: madeUpKey,
        steps: [
          {
            kind: "response",
            status: 200,
            bodyText: JSON.stringify({
              data: [{ b64_json: Buffer.from(picture).toString("base64") }],
            }),
          },
        ],
      }),
    );
    const studioWithCreds = imageStudioFor(cli.stateRoot, credentials);
    if (studioWithCreds.kind !== "ready") throw new Error("expected ready");
    const req2 = {
      ...request2,
      caption: madeUpConcept.caption,
      prompt: String(fieldIn(fieldIn(planned2.plan.data, "request"), "prompt")),
      size: madeUpConcept.size,
    };
    const preDrawn = await studioWithCreds.port.draw(
      req2,
      yesForRequest(req2),
      never,
      (req) => {
        const ran = Bun.spawnSync([req.executable, ...req.args], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        return Promise.resolve({
          kind: "ran",
          stdout: ran.stdout.toString(),
          stderr: ran.stderr.toString(),
          exitCode: ran.exitCode,
          terminationConfirmed: true,
          outputTruncated: false,
        });
      },
    );
    expect(preDrawn.kind).toBe("done");

    credentialsPath = null;
    const collected = await cli.run(planned2.yes);
    expect(collected.causeCode).toBe("SUCCESS_COMPLETED");
  });
});

describe("doctor check credentials.found", () => {
  test("not set up without picture-program, pass when found, fail when missing or bad settings, starting no program", async () => {
    const stateRoot = testFolder("acs-wiring-doc-");
    folders.push(stateRoot);
    const noRun = () => Promise.reject(new Error("must start no program"));

    const check = (creds: string | null) => {
      const [only] = credentialsChecksFor(stateRoot, creds)(noRun, new Map());
      if (only === undefined) throw new Error("expected one check");
      return only;
    };

    const unset = await check(null).look(never);
    expect(unset.status).toBe("not set up");
    expect(unset.repair?.applicability).toBe("none");

    const madeUpCreds = "/a/system/folder/credentials";
    writeFileSync(
      join(stateRoot, "settings.json"),
      JSON.stringify({ "picture-program": program }),
    );
    const passed = await check(madeUpCreds).look(never);
    expect(passed.status).toBe("pass");
    expect(passed.cause).toContain(madeUpCreds);
    expect(passed.cause).toContain("not the key or its rule");

    const missing = await check(null).look(never);
    expect(missing.status).toBe("fail");
    expect(missing.repair?.applicability).toBe("person");
    expect(missing.cause).toContain(missingCredentialsProblem.cause);

    writeFileSync(
      join(stateRoot, "settings.json"),
      JSON.stringify({ "picture-program": "relative-program" }),
    );
    const badSetting = await check(madeUpCreds).look(never);
    expect(badSetting.status).toBe("fail");
    expect(badSetting.repair?.applicability).toBe("person");
    expect(badSetting.cause).toContain("picture-program");

    writeFileSync(join(stateRoot, "settings.json"), "{ invalid json, }");
    const unreadable = await check(madeUpCreds).look(never);
    expect(unreadable.status).toBe("fail");
    expect(unreadable.repair?.applicability).toBe("person");
    expect(unreadable.cause).toContain("settings.json");
  });
});
