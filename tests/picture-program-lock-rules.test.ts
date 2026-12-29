import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  checkFileLock,
  takeFileLock,
  type CheckFileLockResult,
  type FileLockCause,
  type TakeFileLockResult,
} from "agent-cli-kernel/file-lock";
import { stateWords } from "../src/commands/meme-state.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { lookRunFolder } from "../src/image-studio/run-look.ts";
import { studioLock } from "../src/image-studio/studio-lock.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import { resultRecordJson } from "../src/image-studio/result-rules.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
  type ResultRecord,
} from "../src/image-studio/rules.ts";
import {
  createSentBytes,
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import type { CredentialsPort } from "../src/shared/ports.ts";
import {
  createLockSetup,
  lockRequestFor,
  lockRunKeyFor,
  lockTestPng,
} from "./support/picture-program-lock-setup.ts";
import {
  baseNowMilliseconds,
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";

function makeDoneResponse(): Response {
  return new Response(
    JSON.stringify({
      created: 1735286400,
      model: "gpt-image-2.6-sunburst",
      data: [{ b64_json: Buffer.from(lockTestPng).toString("base64") }],
      usage: {
        input_tokens: 100,
        input_tokens_details: { image_tokens: 0, text_tokens: 100 },
        output_tokens: 2000,
        total_tokens: 2100,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("picture program lock rules and guarantees", () => {
  test("take back next.json before checking program.lock so a late program sends nothing", async () => {
    const h = createLockSetup("acs-one-p6-");
    try {
      let sentByLateProgram = 0;
      let nextExistedDuringProgramLockCheck = false;
      const req = lockRequestFor("run-p6-late", "Late starter");
      const credentials: CredentialsPort = {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () =>
          Promise.resolve({ kind: "stopped", by: "limit" as const }),
      };
      let checkCount = 0;
      const studio = new PictureProgramStudio({
        picturesFolder: h.picturesFolder,
        credentials,
        program: "picture-program",
        credential: "openai-api-key",
        locks: {
          takeCommand: (folder) => takeFileLock(join(folder, "command.lock")),
          checkCommand: (folder) => checkFileLock(join(folder, "command.lock")),
          takeProgram: (folder) => takeFileLock(join(folder, "program.lock")),
          checkProgram: (folder) => {
            checkCount += 1;
            if (checkCount === 2) {
              nextExistedDuringProgramLockCheck = existsSync(
                join(folder, "next.json"),
              );
            }
            return checkFileLock(join(folder, "program.lock"));
          },
        },
      });
      const answer = await studio.draw(req, yesForRequest(req), never);
      expect(nextExistedDuringProgramLockCheck).toBe(false);
      expect(existsSync(join(h.picturesFolder, "next.json"))).toBe(false);
      expect(answer.kind).toBe("refused");
      const lateCode = await runPictureProgram({
        folder: h.picturesFolder,
        env: { OPENAI_API_KEY: madeUpKey },
        signal: never,
        now: () => Date.now(),
        call: () => {
          sentByLateProgram += 1;
          return Promise.resolve(makeDoneResponse());
        },
      });
      expect(lateCode).toBe(3);
      expect(sentByLateProgram).toBe(0);
    } finally {
      await h.cleanup();
    }
  });

  test("Run A in doubt stays in doubt while Run B is being drawn", async () => {
    const h = createLockSetup("acs-one-p7-");
    try {
      const runA = lockRequestFor("run-p7-doubt-a", "In doubt A");
      const runB = lockRequestFor("run-p7-live-b", "Live B");
      const folderA = join(h.picturesFolder, runA.run.text);
      mkdirSync(folderA, { mode: 0o700, recursive: true });
      createSentBytes(folderA);
      const lock = takeFileLock(join(h.picturesFolder, "program.lock"));
      if (lock.status !== "taken")
        throw new Error(`Expected taken, got ${lock.status}`);
      try {
        writeRunBytes(
          h.picturesFolder,
          "drawing.json",
          jsonRecordBytes({ version: 1, run: runB.run.text }),
        );
        const studio = h.makeStudio();
        expect(await studio.look(runA.run)).toMatchObject({
          kind: "in-doubt",
          causeCode: "no-result",
          sent: true,
          paid: "unknown",
        });
        expect(await studio.look(runB.run)).toEqual({ kind: "drawing" });
      } finally {
        lock.lock.release();
      }
    } finally {
      await h.cleanup();
    }
  });

  test("program lock deleted or replaced before sending sends nothing and records lost lock", async () => {
    for (const mode of ["deleted", "replaced"] as const) {
      const h = pictureProgramSetup();
      try {
        let tampered = false;
        h.useProgramNow(() => {
          if (!tampered) {
            tampered = true;
            const lockPath = join(h.picturesFolder, "program.lock");
            rmSync(lockPath, { force: true });
            if (mode === "replaced")
              writeFileSync(lockPath, "other-lock\n", { mode: 0o600 });
          }
          return baseNowMilliseconds;
        });
        h.answerWith(() => makeDoneResponse());
        const req = pictureRequestFor(`run-p8-${mode}`);
        const answer = await h.studio.draw(req, yesForRequest(req), never);
        expect(h.requests()).toBe(0);
        expect(existsSync(join(h.picturesFolder, req.run.text, "sent"))).toBe(
          false,
        );
        const unsentText = readFileSync(
          join(h.picturesFolder, req.run.text, "unsent.json"),
          "utf8",
        );
        expect(JSON.parse(unsentText)).toMatchObject({
          causeCode: "lock-lost",
        });
        if (mode === "deleted") {
          expect(answer.kind).toBe("refused");
          if (answer.kind === "refused") {
            expect(answer.cause.toLowerCase()).toContain("lock");
            expect(answer.repair.length).toBeGreaterThan(0);
          }
        } else {
          expect(answer).toMatchObject({
            kind: "in-doubt",
            causeCode: "lock-unusable",
            sent: "unknown",
            paid: "unknown",
          });
        }
      } finally {
        h.cleanup();
      }
    }
  });

  const kernelCauses: readonly FileLockCause[] = [
    "link",
    "not-a-plain-file",
    "wrong-owner",
    "wrong-mode",
    "folder-not-private",
    "replaced",
    "cannot-open",
  ];

  type LockCase = {
    readonly label: string;
    readonly takeResult: TakeFileLockResult;
    readonly checkResult: CheckFileLockResult;
  };

  const lockCases: readonly LockCase[] = [
    ...kernelCauses.map(
      (cause): LockCase => ({
        label: cause,
        takeResult: { status: "unusable", cause, detail: "EACCES" },
        checkResult: { status: "unusable", cause, detail: "EACCES" },
      }),
    ),
    {
      label: "unsupported",
      takeResult: { status: "unsupported", detail: "network disk" },
      checkResult: { status: "unsupported", detail: "network disk" },
    },
  ];

  test.each(lockCases)(
    "lock result $label refuses draw with plain cause and repair, look with sent is in doubt, look without sent is never not-sent",
    async ({ takeResult, checkResult }) => {
      const h = createLockSetup("acs-one-p9-");
      try {
        let called = 0;
        const studio = new PictureProgramStudio({
          picturesFolder: h.picturesFolder,
          credentials: {
            lease: (credential) =>
              Promise.resolve({ kind: "missing", credential }),
            runProgram: () => {
              called += 1;
              return Promise.resolve({ kind: "ended" as const });
            },
          },
          program: "picture-program",
          credential: "openai-api-key",
          locks: {
            takeCommand: () => takeResult,
            checkCommand: () => ({ status: "free" }),
            takeProgram: () => takeResult,
            checkProgram: () => checkResult,
          },
        });
        const unsentReq = lockRequestFor("run-p9-unsent");
        const drawAns = await studio.draw(
          unsentReq,
          yesForRequest(unsentReq),
          never,
        );
        expect(called).toBe(0);
        expect(drawAns.kind).toBe("refused");
        if (drawAns.kind === "refused") {
          expect(drawAns.cause.length).toBeGreaterThan(10);
          expect(drawAns.repair).toContain(h.picturesFolder);
        }
        const lookWithoutSent = await studio.look(unsentReq.run);
        expect(lookWithoutSent.kind).toBe("in-doubt");
        if (lookWithoutSent.kind === "in-doubt") {
          expect(lookWithoutSent.causeCode).toBe("lock-unusable");
          expect(lookWithoutSent.sent).toBe("unknown");
          expect(lookWithoutSent.paid).toBe("unknown");
          const words = stateWords(unsentReq.run, lookWithoutSent);
          expect(words.message).toContain(
            "Nobody knows yet whether the request was sent",
          );
        }
        const sentReq = lockRequestFor("run-p9-sent");
        const sentFolder = join(h.picturesFolder, sentReq.run.text);
        mkdirSync(sentFolder, { mode: 0o700, recursive: true });
        createSentBytes(sentFolder);
        const lookWithSent = await studio.look(sentReq.run);
        expect(lookWithSent).toMatchObject({
          kind: "in-doubt",
          causeCode: "lock-unusable",
          sent: true,
          paid: "unknown",
        });
      } finally {
        await h.cleanup();
      }
    },
  );

  test("symlink, directory, and wrong mode on real program.lock never answer not-sent", async () => {
    for (const setup of [
      (lockPath: string, root: string) =>
        symlinkSync(join(root, "nonexistent-target"), lockPath),
      (lockPath: string) => mkdirSync(lockPath, { mode: 0o700 }),
      (lockPath: string) => {
        writeFileSync(lockPath, "bad\n", { mode: 0o600 });
        chmodSync(lockPath, 0o644);
      },
    ]) {
      const h = createLockSetup("acs-one-p9fs-");
      try {
        const lockPath = join(h.picturesFolder, "program.lock");
        setup(lockPath, h.root);
        const studio = h.makeStudio();
        const req = lockRequestFor("run-p9-fs");
        const looked = await studio.look(req.run);
        expect(looked).toMatchObject({
          kind: "in-doubt",
          sent: "unknown",
          paid: "unknown",
        });
        const drawn = await studio.draw(req, yesForRequest(req), never);
        expect(drawn.kind).toBe("refused");
      } finally {
        await h.cleanup();
      }
    }
  });

  test("a look creates no file and never makes a take fail", async () => {
    const h = createLockSetup("acs-one-p10-");
    try {
      const studio = h.makeStudio();
      const run = lockRunKeyFor("run-p10-empty");
      expect(await studio.look(run)).toEqual({ kind: "not-sent" });
      expect(readdirSync(h.picturesFolder)).toEqual([]);
      const tookCmd = takeFileLock(join(h.picturesFolder, "command.lock"));
      const tookProg = takeFileLock(join(h.picturesFolder, "program.lock"));
      expect(tookCmd.status).toBe("taken");
      expect(tookProg.status).toBe("taken");
      if (tookCmd.status === "taken") tookCmd.lock.release();
      if (tookProg.status === "taken") tookProg.lock.release();
    } finally {
      await h.cleanup();
    }
  });

  test("a result written between a look's two reads is shown, not doubt", async () => {
    const h = createLockSetup("acs-one-p11-");
    try {
      const req = lockRequestFor("run-p11-between", "Between reads");
      const runFolder = join(h.picturesFolder, req.run.text);
      mkdirSync(runFolder, { mode: 0o700, recursive: true });
      const reqBytes = jsonRecordBytes(
        requestRecordJson(requestRecordFrom(req)),
      );
      writeRunBytes(runFolder, "request.json", reqBytes);
      createSentBytes(runFolder);

      const studio = new PictureProgramStudio({
        picturesFolder: h.picturesFolder,
        credentials: {
          lease: (credential) =>
            Promise.resolve({ kind: "missing", credential }),
          runProgram: () => Promise.resolve({ kind: "ended" as const }),
        },
        program: "picture-program",
        credential: "openai-api-key",
        locks: {
          takeCommand: (folder) => takeFileLock(join(folder, "command.lock")),
          checkCommand: (folder) => checkFileLock(join(folder, "command.lock")),
          takeProgram: (folder) => takeFileLock(join(folder, "program.lock")),
          checkProgram: () => {
            writeRunBytes(runFolder, "picture.png", lockTestPng);
            const rec: ResultRecord = {
              version: 1,
              run: req.run,
              requestSha256: sha256Of(reqBytes),
              bodySha256: "a".repeat(64),
              promptSha256: "b".repeat(64),
              captionSha256: "c".repeat(64),
              referenceSha256s: [],
              openAiRequestId: "req_p11",
              model: "gpt-image-2.6-sunburst",
              outcome: {
                kind: "done",
                pictureSha256: sha256Of(lockTestPng),
                costUsCents: 10,
                costFrom: "estimate",
                tokens: null,
              },
            };
            writeRunBytes(
              runFolder,
              "result.json",
              jsonRecordBytes(resultRecordJson(rec)),
            );
            return { status: "free" };
          },
        },
      });
      const looked = await studio.look(req.run);
      expect(looked.kind).toBe("done");
    } finally {
      await h.cleanup();
    }
  });

  test("next.json of another command is never removed", async () => {
    const h = createLockSetup("acs-one-p12-");
    try {
      const reqA = lockRequestFor("run-p12-a", "Command A");
      const reqB = lockRequestFor("run-p12-b", "Command B");
      const otherNextBytes = jsonRecordBytes(
        nextRecordJson({
          version: 2,
          run: reqB.run,
          requestSha256: "a".repeat(64),
          yesSha256: "b".repeat(64),
          deadlineMilliseconds: 1000,
          goodUntilMilliseconds: Date.now() + 60_000,
        }),
      );
      const studio = new PictureProgramStudio({
        picturesFolder: h.picturesFolder,
        credentials: {
          lease: (credential) =>
            Promise.resolve({ kind: "missing", credential }),
          runProgram: () => {
            writeRunBytes(h.picturesFolder, "next.json", otherNextBytes);
            return Promise.resolve({ kind: "ended" as const });
          },
        },
        program: "picture-program",
        credential: "openai-api-key",
      });
      await studio.draw(reqA, yesForRequest(reqA), never);
      const nextPath = join(h.picturesFolder, "next.json");
      expect(existsSync(nextPath)).toBe(true);
      expect([...readFileSync(nextPath)]).toEqual([...otherNextBytes]);
    } finally {
      await h.cleanup();
    }
  });
});

test.each([0, 1])(
  "a Run folder swapped for a file during look %i is never called sent",
  async (attempt) => {
    const h = createLockSetup("acs-one-swapped-");
    try {
      const request = lockRequestFor("run-swapped");
      const runFolder = join(h.picturesFolder, request.run.text);
      const locks = {
        ...studioLock,
        checkProgram: () => {
          writeFileSync(runFolder, "");
          return { status: "free" as const };
        },
      };
      const swapped = {
        kind: "in-doubt",
        causeCode: "folder-unusable",
        message: `The Run folder ${runFolder} cannot be used.`,
        sent: "unknown",
      };
      const look = () =>
        lookRunFolder(
          h.picturesFolder,
          request.run,
          locks,
          Date.now(),
          attempt,
        );
      expect(look()).toMatchObject(swapped);
      expect(look()).toMatchObject(swapped);
    } finally {
      await h.cleanup();
    }
  },
);
