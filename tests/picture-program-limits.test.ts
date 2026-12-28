import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { boundedWait } from "./support/bounded-wait.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { waitForPath } from "./support/picture-program-plan.ts";
import { testFolder } from "./support/test-folder.ts";

const pictureAnswer = JSON.stringify({
  model: "gpt-image-2.6-sunburst",
  data: [
    {
      b64_json: Buffer.from(
        createPictureBytes({
          width: 4,
          height: 4,
          colorType: 6,
          bitDepth: 8,
          interlace: 0,
        }),
      ).toString("base64"),
    },
  ],
});

test("a picture that cannot be saved leaves no result behind, because the picture is always written first", async () => {
  const h = pictureProgramSetup();
  const request = pictureRequestFor("run-picture-first-1");
  const runFolder = join(h.picturesFolder, request.run.text);
  h.answerWith(() => new Response(pictureAnswer, { status: 200 }));
  h.changeBeforeProgram(() =>
    mkdirSync(join(runFolder, "picture.png", "in-the-way"), {
      recursive: true,
    }),
  );
  try {
    const answer = await h.studio.draw(request, yesForRequest(request), never);
    expect(answer).toMatchObject({
      kind: "in-doubt",
      causeCode: "no-result",
      sent: true,
      paid: "unknown",
    });
    expect(existsSync(join(runFolder, "sent"))).toBe(true);
    expect(existsSync(join(runFolder, "result.json"))).toBe(false);
    expect(answer).toEqual(await h.studio.look(request.run));
  } finally {
    h.cleanup();
  }
});

test("a request file changed after it was asked for is never sent", async () => {
  const h = pictureProgramSetup();
  const request = pictureRequestFor("run-changed-1");
  const file = join(h.picturesFolder, request.run.text, "request.json");
  h.changeBeforeProgram(() =>
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("Low tide", "High tide"),
    ),
  );
  try {
    expect(
      (await h.studio.draw(request, yesForRequest(request), never)).kind,
    ).toBe("refused");
    expect(h.requests()).toBe(0);
  } finally {
    h.cleanup();
  }
});

test("a good picture inside an answer over 32 MiB is not used, and one just under is", async () => {
  const h = pictureProgramSetup();
  const limit = 32 * 1024 * 1024;
  try {
    for (const [label, bytes, kind] of [
      ["run-answer-under", limit, "done"],
      ["run-answer-over", limit + 1, "failed"],
    ] as const) {
      h.answerWith(
        () => new Response(pictureAnswer.padEnd(bytes, " "), { status: 200 }),
      );
      const req = pictureRequestFor(label);
      expect((await h.studio.draw(req, yesForRequest(req), never)).kind).toBe(
        kind,
      );
    }
  } finally {
    h.cleanup();
  }
});

test("a stop ends every process the program started, even one that ignores the first signal", async () => {
  const root = testFolder("pic-group-");
  const groupFile = join(root, "group");
  const stop = new AbortController();
  const credentials = new FakeCredentials(new Map([["openai-api-key", "x"]]), {
    programs: new Map([
      [
        "picture-program",
        {
          command: [
            `${sep}bin${sep}sh`,
            "-c",
            "sh -c 'trap \"\" TERM; echo $PPID > group.part; mv group.part group; while :; do sleep 0.05; done' & wait",
          ],
          workingFolder: root,
          home: root,
          envKey: "OPENAI_API_KEY",
          limitMilliseconds: 4500,
          graceMilliseconds: 200,
        },
      ],
    ]),
  });
  try {
    const ran = credentials.runProgram({
      program: "picture-program",
      credential: "openai-api-key",
      longerThanMilliseconds: 100,
      signal: stop.signal,
    });
    await boundedWait([waitForPath(groupFile)], {
      limitMilliseconds: 5000,
      what: groupFile,
    });
    stop.abort();
    expect(await ran).toEqual({ kind: "stopped", by: "signal" });
    const group = Number(readFileSync(groupFile, "utf8"));
    expect(group).toBeGreaterThan(1);
    expect(() => process.kill(-group, 0)).toThrow("ESRCH");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
