import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  checkFileLock,
  takeFileLock,
  type TakeFileLockResult,
} from "agent-cli-kernel/file-lock";
import type { ImageRequest } from "../src/concept/rules.ts";
import { stateWords } from "../src/commands/meme-state.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import { resultRecordJson } from "../src/image-studio/result-rules.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  createSentBytes,
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import type { StudioLock } from "../src/image-studio/studio-lock.ts";
import { sha256Of } from "../src/keep/rules.ts";
import {
  createLockSetup,
  lockRequestFor,
  lockTestPng,
  okResponseStep,
} from "./support/picture-program-lock-setup.ts";
import { never, yesForRequest } from "./support/picture-program-setup.ts";

type FileLock = Extract<
  TakeFileLockResult,
  { readonly status: "taken" }
>["lock"];

const realLock: StudioLock = {
  takeCommand: (folder) => takeFileLock(join(folder, "command.lock")),
  checkCommand: (folder) => checkFileLock(join(folder, "command.lock")),
  checkProgram: (folder) => checkFileLock(join(folder, "program.lock")),
  takeProgram: (folder) => takeFileLock(join(folder, "program.lock")),
};

function finishRun(picturesFolder: string, request: ImageRequest): void {
  const runFolder = join(picturesFolder, request.run.text);
  mkdirSync(runFolder, { mode: 0o700, recursive: true });
  const requestBytes = jsonRecordBytes(
    requestRecordJson(requestRecordFrom(request)),
  );
  writeRunBytes(runFolder, "request.json", requestBytes);
  createSentBytes(runFolder);
  writeRunBytes(runFolder, "picture.png", lockTestPng);
  writeRunBytes(
    runFolder,
    "result.json",
    jsonRecordBytes(
      resultRecordJson({
        version: 1,
        run: request.run,
        requestSha256: sha256Of(requestBytes),
        bodySha256: "a".repeat(64),
        promptSha256: "b".repeat(64),
        captionSha256: "c".repeat(64),
        referenceSha256s: [],
        openAiRequestId: "req_change_1",
        model: "gpt-image-2.6-sunburst",
        outcome: {
          kind: "done",
          pictureSha256: sha256Of(lockTestPng),
          costUsCents: 10,
          costFrom: "estimate",
          tokens: null,
        },
      }),
    ),
  );
}

function writeProgramRun(picturesFolder: string, run: string): void {
  writeRunBytes(
    picturesFolder,
    "drawing.json",
    jsonRecordBytes({ version: 1, run }),
  );
}

function writeNext(picturesFolder: string, request: ImageRequest): void {
  writeRunBytes(
    picturesFolder,
    "next.json",
    jsonRecordBytes(
      nextRecordJson({
        version: 2,
        run: request.run,
        requestSha256: "a".repeat(64),
        yesSha256: "b".repeat(64),
        deadlineMilliseconds: 1000,
        goodUntilMilliseconds: Date.now() + 60_000,
      }),
    ),
  );
}

function takeProgram(picturesFolder: string): FileLock {
  const taken = takeFileLock(join(picturesFolder, "program.lock"));
  if (taken.status !== "taken") throw new Error(`Got ${taken.status}.`);
  return taken.lock;
}

function studioWith(
  picturesFolder: string,
  runProgram: () => void,
  locks: StudioLock = realLock,
): PictureProgramStudio {
  return new PictureProgramStudio({
    picturesFolder,
    credentials: {
      lease: (credential) => Promise.resolve({ kind: "missing", credential }),
      runProgram: () => {
        runProgram();
        return Promise.resolve({ kind: "stopped", by: "limit" });
      },
    },
    program: "picture-program",
    credential: "openai-api-key",
    locks,
  });
}

test("a program that has the lock but has not named its Run yet is never hidden by a dead program's drawing.json", async () => {
  const h = createLockSetup("acs-one-stale-");
  let held: FileLock | undefined;
  try {
    const request = lockRequestFor("run-stale-name");
    writeProgramRun(h.picturesFolder, "run-dead-before");
    let namedAtStart = "";
    const studio = studioWith(h.picturesFolder, () => {
      namedAtStart = readFileSync(
        join(h.picturesFolder, "drawing.json"),
        "utf8",
      );
      held = takeProgram(h.picturesFolder);
    });
    const answer = await studio.draw(request, yesForRequest(request), never);
    expect(answer).toEqual({ kind: "drawing" });
    expect(JSON.parse(namedAtStart)).toEqual({
      version: 1,
      run: request.run.text,
    });
  } finally {
    held?.release();
    await h.cleanup();
  }
});

test("a dead program's drawing.json that cannot be replaced stops the next picture before anything is sent", async () => {
  const h = createLockSetup("acs-one-stuck-");
  try {
    const request = lockRequestFor("run-stuck-name");
    mkdirSync(join(h.picturesFolder, "drawing.json"));
    writeFileSync(join(h.picturesFolder, "drawing.json", "keep"), "");
    let started = 0;
    const studio = studioWith(h.picturesFolder, () => {
      started += 1;
    });
    const answer = await studio.draw(request, yesForRequest(request), never);
    if (answer.kind !== "refused") throw new Error(`Got ${answer.kind}.`);
    expect(answer.cause).toContain("drawing.json");
    expect(started).toBe(0);
  } finally {
    await h.cleanup();
  }
});

test("after its command died, a program that has the lock and has not named its Run yet is seen as drawing the Run in next.json", async () => {
  const h = createLockSetup("acs-one-orphan-");
  const request = lockRequestFor("run-orphan");
  writeNext(h.picturesFolder, request);
  const held = takeProgram(h.picturesFolder);
  try {
    const studio = studioWith(h.picturesFolder, () => {});
    expect(await studio.look(request.run)).toEqual({ kind: "drawing" });
    expect(await studio.draw(request, yesForRequest(request), never)).toEqual({
      kind: "drawing",
    });
  } finally {
    held.release();
    await h.cleanup();
  }
});

test("a Run whose program finishes while the lock is checked gives its picture and starts no second program", async () => {
  const h = createLockSetup("acs-one-late-");
  try {
    const request = lockRequestFor("run-late-finish");
    let started = 0;
    const studio = studioWith(
      h.picturesFolder,
      () => {
        started += 1;
      },
      {
        ...realLock,
        checkProgram: () => {
          finishRun(h.picturesFolder, request);
          return { status: "free" };
        },
      },
    );
    expect(
      await studio.draw(request, yesForRequest(request), never),
    ).toMatchObject({ kind: "done" });
    expect(started).toBe(0);
  } finally {
    await h.cleanup();
  }
});

test("a Run that finishes just before the next Run starts drawing is shown, not called in doubt", async () => {
  const h = createLockSetup("acs-one-next-");
  try {
    const request = lockRequestFor("run-just-finished");
    const runFolder = join(h.picturesFolder, request.run.text);
    mkdirSync(runFolder, { mode: 0o700 });
    createSentBytes(runFolder);
    const studio = studioWith(h.picturesFolder, () => {}, {
      ...realLock,
      checkProgram: () => {
        finishRun(h.picturesFolder, request);
        writeProgramRun(h.picturesFolder, "run-drawn-next");
        return { status: "held" };
      },
    });
    expect(await studio.look(request.run)).toMatchObject({ kind: "done" });
  } finally {
    await h.cleanup();
  }
});

test("a request whose command died before the program started is never called not sent while it can still go out", async () => {
  const h = createLockSetup("acs-one-waiting-");
  try {
    const request = lockRequestFor("run-waiting");
    writeNext(h.picturesFolder, request);
    let now = Date.now();
    const studio = new PictureProgramStudio({
      picturesFolder: h.picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => Promise.resolve({ kind: "stopped", by: "limit" }),
      },
      program: "picture-program",
      credential: "openai-api-key",
      now: () => now,
    });
    expect(await studio.look(request.run)).toEqual({ kind: "drawing" });
    now += 60_001;
    expect(await studio.look(request.run)).toEqual({ kind: "not-sent" });
  } finally {
    await h.cleanup();
  }
});

test("a second command for the same Run says drawing even before the first has saved its request", async () => {
  const h = createLockSetup("acs-one-same-");
  try {
    const request = lockRequestFor("run-same-moment");
    const yes = yesForRequest(request);
    const second = studioWith(h.picturesFolder, () => {});
    let during: ReturnType<typeof second.draw> | undefined;
    let looked: ReturnType<typeof second.look> | undefined;
    const first = new PictureProgramStudio({
      picturesFolder: h.picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => Promise.resolve({ kind: "stopped", by: "limit" }),
      },
      program: "picture-program",
      credential: "openai-api-key",
      now: () => {
        during ??= second.draw(request, yes, never);
        looked ??= second.look(request.run);
        return Date.now();
      },
    });
    await first.draw(request, yes, never);
    expect(await during).toEqual({ kind: "drawing" });
    expect(await looked).toEqual({ kind: "drawing" });
  } finally {
    await h.cleanup();
  }
});

test("an empty program.lock left by a kill is repaired by the next draw", async () => {
  const h = createLockSetup("acs-one-empty-");
  try {
    writeFileSync(join(h.picturesFolder, "program.lock"), "", { mode: 0o600 });
    h.setPlan({ steps: [okResponseStep()] });
    const request = lockRequestFor("run-empty-lock");
    expect(
      await h.makeStudio().draw(request, yesForRequest(request), never),
    ).toMatchObject({ kind: "done" });
  } finally {
    await h.cleanup();
  }
});

test.each(["command.lock", "program.lock"])(
  "a copied-back %s names the repair that works, in draw and in look",
  async (name) => {
    const h = createLockSetup("acs-one-copied-");
    try {
      const lockPath = join(h.picturesFolder, name);
      const taken = takeFileLock(lockPath);
      if (taken.status !== "taken") throw new Error(`Got ${taken.status}.`);
      taken.lock.release();
      const saved = join(h.root, "saved.lock");
      copyFileSync(lockPath, saved);
      rmSync(lockPath);
      writeFileSync(join(h.root, "spare"), "");
      copyFileSync(saved, lockPath);
      h.setPlan({ steps: [okResponseStep()] });
      const request = lockRequestFor("run-copied-lock");
      const studio = h.makeStudio();
      const repair = `delete ${lockPath}`;
      const answer = await studio.draw(request, yesForRequest(request), never);
      if (answer.kind !== "refused") throw new Error(`Got ${answer.kind}.`);
      expect(answer.repair).toContain(repair);
      const looked = await studio.look(request.run);
      const words = stateWords(request.run, looked).message;
      expect(looked.kind).toBe("in-doubt");
      expect(words).toContain(repair);
      expect(words).not.toContain("never sent again");
      rmSync(lockPath);
      expect(
        await studio.draw(request, yesForRequest(request), never),
      ).toMatchObject({ kind: "done" });
    } finally {
      await h.cleanup();
    }
  },
);

test("a live program whose drawing.json is damaged is never hidden by another command", async () => {
  const h = createLockSetup("acs-one-damaged-");
  const held = takeProgram(h.picturesFolder);
  try {
    writeFileSync(join(h.picturesFolder, "drawing.json"), "{", { mode: 0o600 });
    const request = lockRequestFor("run-damaged-name");
    const studio = studioWith(h.picturesFolder, () => {});
    expect(await studio.look(request.run)).toEqual({ kind: "drawing" });
    expect(await studio.draw(request, yesForRequest(request), never)).toEqual({
      kind: "drawing",
    });
    const runFolder = join(h.picturesFolder, request.run.text);
    mkdirSync(runFolder, { mode: 0o700 });
    createSentBytes(runFolder);
    expect(await studio.look(request.run)).toEqual({ kind: "drawing" });
  } finally {
    held.release();
    await h.cleanup();
  }
});

test("a command that lost its lock while saving starts no program and takes its request back", async () => {
  const h = createLockSetup("acs-one-lost-");
  try {
    const request = lockRequestFor("run-lost-command");
    let started = 0;
    const studio = studioWith(
      h.picturesFolder,
      () => {
        started += 1;
      },
      {
        ...realLock,
        checkProgram: (folder) => {
          rmSync(join(folder, "command.lock"), { force: true });
          return realLock.checkProgram(folder);
        },
      },
    );
    const answer = await studio.draw(request, yesForRequest(request), never);
    expect(answer.kind).toBe("refused");
    expect(started).toBe(0);
    expect(await studio.look(request.run)).toEqual({ kind: "not-sent" });
  } finally {
    await h.cleanup();
  }
});

test("a request that cannot be taken back leaves the Run in doubt, never unsent", async () => {
  const h = createLockSetup("acs-one-kept-");
  try {
    const request = lockRequestFor("run-kept-request");
    const studio = studioWith(h.picturesFolder, () => {
      rmSync(join(h.picturesFolder, "next.json"));
      mkdirSync(join(h.picturesFolder, "next.json"));
    });
    expect(
      await studio.draw(request, yesForRequest(request), never),
    ).toMatchObject({ kind: "in-doubt", sent: "unknown", paid: "unknown" });
  } finally {
    await h.cleanup();
  }
});

test("a Run that is sent and finished between a look's two reads is shown, not called unsent", async () => {
  const h = createLockSetup("acs-one-both-");
  try {
    const request = lockRequestFor("run-both-reads");
    const studio = studioWith(h.picturesFolder, () => {}, {
      ...realLock,
      checkProgram: () => {
        finishRun(h.picturesFolder, request);
        return { status: "free" };
      },
    });
    expect(await studio.look(request.run)).toMatchObject({ kind: "done" });
  } finally {
    await h.cleanup();
  }
});

test("a program that cannot name its Run sends nothing", async () => {
  const h = createLockSetup("acs-one-unnamed-");
  try {
    const request = lockRequestFor("run-unnamed");
    h.setPlan({ steps: [okResponseStep()] });
    let requests = 0;
    const studio = new PictureProgramStudio({
      picturesFolder: h.picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: async () => {
          rmSync(join(h.picturesFolder, "drawing.json"));
          mkdirSync(join(h.picturesFolder, "drawing.json"));
          await runPictureProgram({
            folder: h.picturesFolder,
            env: { OPENAI_API_KEY: "made-up-key-0001" },
            signal: never,
            now: Date.now,
            call: () => {
              requests += 1;
              return Promise.resolve(new Response("{}", { status: 500 }));
            },
          });
          return { kind: "ended" };
        },
      },
      program: "picture-program",
      credential: "openai-api-key",
    });
    const answer = await studio.draw(request, yesForRequest(request), never);
    expect(answer.kind).toBe("refused");
    expect(requests).toBe(0);
  } finally {
    await h.cleanup();
  }
});
