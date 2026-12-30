import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  drawingImageStudioContract,
  imageStudioBaseContract,
} from "./support/contracts/image-studio.ts";
import type { ProviderReply } from "./support/contracts/image-studio.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  readRecordedRequests,
  waitForPath,
  writeNetworkPlan,
  type FakeNetworkStep,
} from "./support/picture-program-plan.ts";
import { testFolder } from "./support/test-folder.ts";

const testEntryPath = resolve(
  import.meta.dir,
  "./support/picture-program-test-entry.ts",
);
const madeUpKey = "made-up-key-0001";
const samplePng = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

function planStepFor(
  reply: ProviderReply,
  hold?: { readonly reachedFile: string; readonly holdUntilFile: string },
): FakeNetworkStep {
  switch (reply) {
    case "image":
      return {
        kind: "response",
        status: 200,
        requestId: "req_contract_0001",
        bodyText: JSON.stringify({
          created: 1735286400,
          model: "gpt-image-2.6-sunburst",
          data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
          usage: {
            input_tokens: 100,
            input_tokens_details: { image_tokens: 0, text_tokens: 100 },
            output_tokens: 2000,
            total_tokens: 2100,
          },
        }),
        ...(hold !== undefined ? hold : {}),
      };
    case "blocked":
      return {
        kind: "response",
        status: 400,
        requestId: "req_contract_0002",
        bodyText: JSON.stringify({
          error: {
            type: "image_generation_user_error",
            code: "moderation_blocked",
            message: "Do not repeat this message",
            moderation_details: {
              moderation_stage: "output",
              categories: ["violence"],
            },
          },
        }),
      };
    case "error":
      return {
        kind: "response",
        status: 500,
        requestId: "req_contract_0003",
        bodyText: JSON.stringify({
          error: { type: "server_error", message: "Internal error" },
        }),
      };
    case "silence":
      return { kind: "hang" };
    default: {
      const unhandled: never = reply;
      return unhandled;
    }
  }
}

function makePictureProgramContract(reply: ProviderReply) {
  const root = testFolder("picture-program-contract-");
  const picturesFolder = join(root, "pictures");
  const planFolder = join(root, "plan");
  const home = join(root, "home");
  mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
  mkdirSync(home, { mode: 0o700, recursive: true });
  writeNetworkPlan(planFolder, {
    expectedKey: madeUpKey,
    steps: [planStepFor(reply)],
  });
  const credentials = new FakeCredentials(
    new Map([["openai-api-key", madeUpKey]]),
    {
      programs: new Map([
        [
          "picture-program",
          {
            command: [process.execPath, testEntryPath, planFolder],
            workingFolder: picturesFolder,
            home,
            envKey: "OPENAI_API_KEY",
            limitMilliseconds: 4500,
            graceMilliseconds: 300,
          },
        ],
      ]),
    },
  );
  const limits =
    reply === "silence"
      ? { programMilliseconds: 200, studioMilliseconds: 4800 }
      : { programMilliseconds: 4000, studioMilliseconds: 4800 };
  const makePort = () =>
    new PictureProgramStudio({
      picturesFolder,
      credentials,
      program: "picture-program",
      credential: "openai-api-key",
      limits,
    });
  return {
    port: makePort(),
    reopen: makePort,
    sentCount: () => readRecordedRequests(planFolder).length,
    holdNextDraw: () => {
      const reachedFile = join(planFolder, "reached");
      const holdUntilFile = join(planFolder, "release");
      writeNetworkPlan(planFolder, {
        expectedKey: madeUpKey,
        steps: [planStepFor(reply, { reachedFile, holdUntilFile })],
      });
      const reached = waitForPath(reachedFile);
      return {
        reached,
        release: () => writeFileSync(holdUntilFile, "go\n"),
      };
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Answer = ConstructorParameters<typeof FakeImageStudio>[0];

const answers: Readonly<Record<ProviderReply, Answer>> = {
  image: undefined,
  blocked: { kind: "blocked", stage: "output", categories: ["violence"] },
  error: {
    kind: "failed",
    causeCode: "provider-error",
    message: "The provider answered with an error",
    sent: true,
    paid: "no",
    usage: null,
  },
  silence: {
    kind: "in-doubt",
    causeCode: "no-answer",
    message: "No answer came in time",
    sent: true,
    paid: "unknown",
  },
};

imageStudioBaseContract({
  adapter: "fake",
  unknownKind: "not-sent",
  make: () => {
    const port = new FakeImageStudio();
    return {
      port,
      reopen: () => port.reopen(),
      prepareDone: () => undefined,
    };
  },
});

drawingImageStudioContract({
  adapter: "fake",
  make: (reply) => {
    const port = new FakeImageStudio(answers[reply]);
    return {
      port,
      reopen: () => port.reopen(),
      sentCount: () => port.sent.length,
      holdNextDraw: () => port.holdNextDraw(),
    };
  },
});

imageStudioBaseContract({
  adapter: "picture-program",
  unknownKind: "not-sent",
  make: () => {
    const runner = makePictureProgramContract("image");
    return {
      port: runner.port,
      reopen: runner.reopen,
      prepareDone: () => undefined,
      cleanup: runner.cleanup,
    };
  },
});

drawingImageStudioContract({
  adapter: "picture-program",
  make: (reply) => makePictureProgramContract(reply),
});

imageStudioBaseContract({
  adapter: "hand-in",
  unknownKind: "waiting",
  make: () => {
    const root = testFolder("hand-in-contract-");
    const folder = join(root, "hand-in");
    const port = new HandedInImageStudio(folder, readBytes);
    const sample = createPictureBytes({
      width: 4,
      height: 4,
      colorType: 6,
      bitDepth: 8,
      interlace: 0,
    });
    return {
      port,
      reopen: () => new HandedInImageStudio(folder, readBytes),
      prepareDone: (request) => {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${request.run.text}.png`), sample);
      },
      cleanup: () => rmSync(root, { recursive: true }),
    };
  },
});

test("a handed-in picture never has a Run folder, even once it is saved", async () => {
  const folder = testFolder("hand-in-no-folder-");
  const run = RunKey.parse("run-handed-in");
  if (!run.ok) throw new Error(run.cause);
  writeFileSync(join(folder, `${run.value.text}.png`), samplePng);
  const port = new HandedInImageStudio(folder, readBytes);
  expect(await port.hasRunFolder(run.value)).toBe(false);
  rmSync(folder, { recursive: true });
});
