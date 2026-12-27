import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../../src/artifact/rules.ts";
import type { ImageRequest } from "../../src/concept/rules.ts";
import { PictureProgramStudio } from "../../src/image-studio/image-studio.ts";
import { runPictureProgram } from "../../src/image-studio/picture-program.ts";
import type { CredentialsPort } from "../../src/shared/ports.ts";
import { testFolder } from "./test-folder.ts";

export const never = new AbortController().signal;
export const madeUpKey = "made-up-key-0001";

export function pictureRequestFor(label: string): ImageRequest {
  const run = RunKey.parse(label);
  if (!run.ok) throw new Error(run.cause);
  return {
    run: run.value,
    caption: "Low tide, high hopes",
    prompt: "A crab holds an umbrella beside a wide beach.",
    size: "1024x1024",
    quality: "medium",
    references: [],
  };
}

export function pictureProgramSetup() {
  const root = testFolder("pic-refusal-");
  const picturesFolder = join(root, "pictures");
  mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
  let key = madeUpKey;
  let requests = 0;
  let answer = () => new Response("{}", { status: 500 });
  let beforeProgram = () => {};
  const credentials: CredentialsPort = {
    lease: (credential) => Promise.resolve({ kind: "missing", credential }),
    runProgram: async ({ signal }) => {
      beforeProgram();
      await runPictureProgram({
        folder: picturesFolder,
        env: { OPENAI_API_KEY: key },
        signal,
        call: (url, init) => {
          new Request(url, { method: "POST", headers: init.headers ?? {} });
          requests += 1;
          return Promise.resolve(answer());
        },
      });
      return { kind: "ended" };
    },
  };
  return {
    picturesFolder,
    requests: () => requests,
    useKey: (next: string) => {
      key = next;
    },
    answerWith: (next: () => Response) => {
      answer = next;
    },
    changeBeforeProgram: (next: () => void) => {
      beforeProgram = next;
    },
    studio: new PictureProgramStudio({
      picturesFolder,
      credentials,
      program: "picture-program",
      credential: "openai-api-key",
    }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
