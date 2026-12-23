import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  drawingImageStudioContract,
  imageStudioBaseContract,
} from "./support/contracts/image-studio.ts";
import type { ProviderReply } from "./support/contracts/image-studio.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { testFolder } from "./support/test-folder.ts";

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
