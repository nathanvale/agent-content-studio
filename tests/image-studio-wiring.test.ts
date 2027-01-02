import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { imageStudioFor } from "../src/commands/image-studio-wiring.ts";
import {
  planMeme,
  promoteMeme,
  samplePng,
  setTestSpendingCap,
} from "./support/meme.ts";
import {
  never,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { pictureProgramTestEntryPath } from "./support/picture-program-test-entry.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const madeUpKey = "made-up-image-key";
const picture = samplePng(3);
const program = "/a/system/folder/picture-program";

function drawingPort(stateRoot: string, credentials: string | null) {
  writeFileSync(
    join(stateRoot, "settings.json"),
    JSON.stringify({ "picture-program": program }),
  );
  const made = imageStudioFor(stateRoot, credentials);
  if (made.kind !== "ready") throw new Error("Expected an image Studio");
  return made.port;
}

function answerText(causeCode: string, message = "said"): string {
  return JSON.stringify({
    message,
    result: { causeCode, repairAction: "put it right" },
  });
}

async function connectedMeme(options: {
  readonly runs: boolean;
  readonly causeCode: string;
}) {
  const folder = testFolder("image-wiring-");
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
  const studio = skeleton({
    imageStudioPort: (stateRoot) => drawingPort(stateRoot, credentials),
  });
  const pictures = join(studio.stateRoot, "pictures");
  writeFileSync(
    credentials,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$@" >> '${join(folder, "asked.txt")}'`,
      options.runs
        ? `cd '${pictures}' && env -i HOME="$HOME" OPENAI_API_KEY='${madeUpKey}' '${process.execPath}' '${pictureProgramTestEntryPath}' '${network}'`
        : ":",
      `printf '%s' '${answerText(options.causeCode)}'`,
    ].join("\n"),
  );
  chmodSync(credentials, 0o755);
  await setTestSpendingCap(studio.stateRoot);
  const { yes } = await planMeme(studio);
  return {
    studio,
    make: () => studio.run(yes),
    asked: () => readFileSync(join(folder, "asked.txt"), "utf8"),
    requests: () => {
      const path = join(network, "requests.jsonl");
      return existsSync(path)
        ? readFileSync(path, "utf8").trim().split("\n").length
        : 0;
    },
    cleanup: () => {
      rmSync(folder, { recursive: true, force: true });
      rmSync(studio.home, { recursive: true, force: true });
    },
  };
}

describe("the image Studio is connected only by its Setting", () => {
  test("with no Setting, pictures are handed in, and any other value is refused with its repair", () => {
    const stateRoot = testFolder("image-setting-");
    try {
      expect(imageStudioFor(stateRoot, null)).toMatchObject({
        kind: "ready",
        port: { capabilities: { kind: "hand-in" } },
      });
      writeFileSync(
        join(stateRoot, "settings.json"),
        JSON.stringify({ "picture-program": "picture-program" }),
      );
      const other = imageStudioFor(stateRoot, null);
      expect(other.kind).toBe("missing");
      expect(other.kind === "missing" ? other.cause : "").toContain(
        "must be the full path",
      );
      expect(drawingPort(stateRoot, null).capabilities).toMatchObject({
        kind: "draw",
        studio: "openai",
      });
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

describe("the key goes only to the picture program", () => {
  test("a meme goes from its Plan to a kept picture, with one request", async () => {
    const meme = await connectedMeme({
      runs: true,
      causeCode: "SUCCESS_COMPLETED",
    });
    try {
      const made = await meme.make();
      expect(made).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      expect(meme.asked().trim().split("\n")).toEqual([
        "exec",
        "--label",
        "openai-image-key",
        "--program",
        program,
        "--json",
      ]);
      const again = await meme.make();
      expect(again.causeCode).toBe("DOMAIN_RUN_USED");
      expect(meme.requests()).toBe(1);
      await promoteMeme(meme.studio, "art-run-test-1");
      expect(JSON.stringify(made)).not.toContain(madeUpKey);
    } finally {
      meme.cleanup();
    }
  });

  test("when the rule refuses, nothing is sent and the same command can go on", async () => {
    const meme = await connectedMeme({
      runs: false,
      causeCode: "DOMAIN_CREDENTIALS_UNAPPROVED",
    });
    try {
      const made = await meme.make();
      expect(made.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
      expect(made.message).toContain("put it right");
      expect(meme.requests()).toBe(0);
      expect((await meme.studio.run(["spending", "show"])).message).toContain(
        "0 of 20 pictures",
      );
    } finally {
      meme.cleanup();
    }
  });
});

const ran = (causeCode: string) => ({
  kind: "ran" as const,
  stdout: answerText(causeCode),
  stderr: "",
  exitCode: 3,
  terminationConfirmed: true,
  outputTruncated: false,
});

const unsent = [
  [
    "the program ended without sending",
    ran("SUCCESS_COMPLETED"),
    "stopped before sending",
  ],
  [
    "the picture program failed before sending",
    ran("DOMAIN_CREDENTIALS_CHILD_FAILED"),
    "stopped before sending",
  ],
  [
    "the rule's time ran out",
    ran("DOMAIN_CREDENTIALS_TIMED_OUT"),
    "stopped before sending",
  ],
  [
    "the key is not saved",
    ran("DOMAIN_CREDENTIALS_MISSING"),
    "Credential openai-image-key is missing",
  ],
  ["no rule allows it", ran("DOMAIN_CREDENTIALS_UNAPPROVED"), "said"],
  [
    "the answer is not JSON",
    {
      ...ran("SUCCESS_COMPLETED"),
      stdout: `nonsense ${madeUpKey}`,
      stderr: madeUpKey,
    },
    "cannot read",
  ],
  [
    "the program was killed",
    { ...ran("SUCCESS_COMPLETED"), exitCode: null },
    "stopped before sending",
  ],
  [
    "it did not start",
    {
      kind: "not-started" as const,
      program: "credentials",
      code: "ENOENT",
      message: "no file",
    },
    "did not start: no file",
  ],
] as const;

test.each(unsent)(
  "when %s, the Run is refused with why, and the key is in no answer",
  async (_name, answer, cause) => {
    const stateRoot = testFolder("image-unsent-");
    try {
      const request = pictureRequestFor("run-unsent-1");
      const drawn = await drawingPort(stateRoot, "/a/credentials").draw(
        request,
        yesForRequest(request),
        never,
        () => Promise.resolve(answer),
      );
      expect(drawn.kind).toBe("refused");
      expect(drawn.kind === "refused" ? drawn.cause : "").toContain(cause);
      expect(JSON.stringify(drawn)).not.toContain(madeUpKey);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  },
);

test("the wait for credentials outlasts the picture program's own four minutes", async () => {
  const stateRoot = testFolder("image-unsent-");
  const waits: number[] = [];
  try {
    const request = pictureRequestFor("run-unsent-3");
    await drawingPort(stateRoot, "/a/credentials").draw(
      request,
      yesForRequest(request),
      never,
      ({ timeoutMilliseconds }) => {
        waits.push(timeoutMilliseconds);
        return Promise.resolve(ran("SUCCESS_COMPLETED"));
      },
    );
    expect(waits).toEqual([360_000]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test("with no credentials program, the Run is refused with what to install", async () => {
  const stateRoot = testFolder("image-unsent-");
  try {
    const request = pictureRequestFor("run-unsent-2");
    expect(
      await drawingPort(stateRoot, null).draw(
        request,
        yesForRequest(request),
        never,
      ),
    ).toMatchObject({
      kind: "refused",
      cause:
        "The credentials program could not be found: this command looked on PATH, then in /usr/local/bin",
    });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
