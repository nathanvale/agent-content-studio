import { expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { sha256Of } from "../src/keep/rules.ts";
import {
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";

const damages: readonly [string, (runFolder: string) => void][] = [
  ["its request is gone", (at) => rmSync(join(at, "request.json"))],
  [
    "its request was changed",
    (at) =>
      writeFileSync(
        join(at, "request.json"),
        readFileSync(join(at, "request.json"), "utf8").replace("crab", "gull"),
      ),
  ],
  ["its folder is open to others", (at) => chmodSync(at, 0o755)],
  ["its result is gone", (at) => rmSync(join(at, "result.json"))],
  [
    "only its sent mark is left",
    (at) => {
      rmSync(join(at, "result.json"));
      rmSync(join(at, "request.json"));
    },
  ],
  [
    "its result was swapped for another Run's",
    (at) =>
      copyFileSync(
        join(at, "..", "run-its-neighbour", "result.json"),
        join(at, "result.json"),
      ),
  ],
  [
    "its result is tied to another Run's request",
    (at) => {
      const theirs = readFileSync(
        join(at, "..", "run-its-neighbour", "request.json"),
      );
      const ours = readFileSync(join(at, "request.json"));
      const result = readFileSync(join(at, "result.json"), "utf8");
      writeFileSync(join(at, "request.json"), theirs);
      writeFileSync(
        join(at, "result.json"),
        result.replace(sha256Of(ours), sha256Of(theirs)),
      );
    },
  ],
  [
    "its result is gone and its request is damaged",
    (at) => {
      rmSync(join(at, "result.json"));
      writeFileSync(join(at, "request.json"), "{}");
    },
  ],
];

test.each(damages)(
  "a sent Run is never called unsent or unpaid when %s: asking again says what looking says",
  async (_name, damage) => {
    const h = pictureProgramSetup();
    try {
      const neighbour = pictureRequestFor("run-its-neighbour");
      await h.studio.draw(neighbour, yesForRequest(neighbour), never);
      const request = pictureRequestFor("run-asked-again");
      const yes = yesForRequest(request);
      await h.studio.draw(request, yes, never);
      damage(join(h.picturesFolder, request.run.text));
      const again = await h.studio.draw(request, yes, never);
      expect(again).toEqual(await h.studio.look(request.run));
      expect(again).toMatchObject({ sent: true, paid: "unknown" });
      expect(h.requests()).toBe(2);
    } finally {
      h.cleanup();
    }
  },
);

test("a different request under a used Run key is refused, and nothing more is sent", async () => {
  const h = pictureProgramSetup();
  try {
    const request = pictureRequestFor("run-other-words");
    await h.studio.draw(request, yesForRequest(request), never);
    const other = { ...request, caption: "High tide" };
    expect(
      await h.studio.draw(other, yesForRequest(other), never),
    ).toMatchObject({ kind: "refused" });
    expect(h.requests()).toBe(1);
  } finally {
    h.cleanup();
  }
});

test("a different request under a sent Run with no result says the Run is in doubt, and nothing more is sent", async () => {
  const h = pictureProgramSetup();
  try {
    const request = pictureRequestFor("run-no-result");
    await h.studio.draw(request, yesForRequest(request), never);
    rmSync(join(h.picturesFolder, request.run.text, "result.json"));
    const other = { ...request, caption: "High tide" };
    expect(
      await h.studio.draw(other, yesForRequest(other), never),
    ).toMatchObject({ kind: "in-doubt", causeCode: "no-result" });
    expect(h.requests()).toBe(1);
  } finally {
    h.cleanup();
  }
});

test("a sent Run whose pictures folder went missing no longer has a Run folder to prove anything", async () => {
  const h = pictureProgramSetup();
  try {
    const request = pictureRequestFor("run-lost-folder");
    await h.studio.draw(request, yesForRequest(request), never);
    expect(await h.studio.hasRunFolder(request.run)).toBe(true);
    rmSync(h.picturesFolder, { recursive: true });
    expect(await h.studio.look(request.run)).toEqual({ kind: "not-sent" });
    expect(await h.studio.hasRunFolder(request.run)).toBe(false);
  } finally {
    h.cleanup();
  }
});

test("a Credentials step that breaks never passes its own words on, and a sent Run stays in doubt", async () => {
  const h = pictureProgramSetup();
  try {
    const request = pictureRequestFor("run-broken-step");
    const runFolder = join(h.picturesFolder, request.run.text);
    let markSent = false;
    const studio = new PictureProgramStudio({
      picturesFolder: h.picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => {
          if (markSent) writeFileSync(join(runFolder, "sent"), "");
          return Promise.reject(new Error(`could not start with ${madeUpKey}`));
        },
      },
      program: "picture-program",
      credential: "openai-api-key",
    });
    const yes = yesForRequest(request);
    const unsent = await studio.draw(request, yes, never);
    expect(unsent.kind).toBe("refused");
    expect(JSON.stringify(unsent)).not.toContain(madeUpKey);
    markSent = true;
    const sent = await studio.draw(request, yes, never);
    expect(sent).toMatchObject({ kind: "in-doubt", causeCode: "no-result" });
    expect(JSON.stringify(sent)).not.toContain(madeUpKey);
  } finally {
    h.cleanup();
  }
});
