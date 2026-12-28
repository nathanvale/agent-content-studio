import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../../src/artifact/rules.ts";
import {
  planTextOf,
  type ImageRequest,
  type ImageRunStudio,
} from "../../src/concept/rules.ts";
import { PictureProgramStudio } from "../../src/image-studio/image-studio.ts";
import { runPictureProgram } from "../../src/image-studio/picture-program.ts";
import type { StudioLimits } from "../../src/image-studio/rules.ts";
import { sha256Of } from "../../src/keep/rules.ts";
import type { CredentialsPort, ImageYes } from "../../src/shared/ports.ts";
import { testFolder } from "./test-folder.ts";

type PretendAnswer = (init: RequestInit) => Response | Promise<Response>;

export const never = new AbortController().signal;
export const madeUpKey = "made-up-key-0001";
export const baseNowMilliseconds = 1_735_286_400_000;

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

export function yesForRequest(
  request: ImageRequest,
  imageStudio: ImageRunStudio = { kind: "studio", studio: "openai" },
): ImageYes {
  const planText = planTextOf(request, imageStudio, {
    archetypes: [{ name: "meme-image", version: null }],
    packs: [],
    items: [],
  });
  return {
    sha256: sha256Of(new TextEncoder().encode(planText)),
    planText,
  };
}

export function pictureProgramSetup(limits?: StudioLimits) {
  const root = testFolder("pic-refusal-");
  const picturesFolder = join(root, "pictures");
  mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
  let key = madeUpKey;
  let requests = 0;
  let answer: PretendAnswer = () => new Response("{}", { status: 500 });
  let beforeProgram = () => {};
  let studioNow = () => baseNowMilliseconds;
  let programNow = () => baseNowMilliseconds;
  const credentials: CredentialsPort = {
    lease: (credential) => Promise.resolve({ kind: "missing", credential }),
    runProgram: async ({ signal }) => {
      beforeProgram();
      await runPictureProgram({
        folder: picturesFolder,
        env: { OPENAI_API_KEY: key },
        signal,
        now: () => programNow(),
        call: async (url, init) => {
          new Request(url, { method: "POST", headers: init.headers ?? {} });
          requests += 1;
          return await answer(init);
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
    useStudioNow: (next: () => number) => {
      studioNow = next;
    },
    useProgramNow: (next: () => number) => {
      programNow = next;
    },
    answerWith: (next: PretendAnswer) => {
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
      now: () => studioNow(),
      ...(limits === undefined ? {} : { limits }),
    }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
