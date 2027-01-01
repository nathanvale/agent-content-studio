import { OpenAiInfographicStudio } from "../src/image-studio/infographic-studio.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { infographicStudioContract } from "./support/contracts/infographic-studio.ts";
import {
  FakeNoteInfographicStudio,
  FakeOutlineInfographicStudio,
} from "./support/fakes/infographic-studio.ts";
import { samplePng } from "./support/meme.ts";
import { pictureProgramSetup } from "./support/picture-program-setup.ts";

infographicStudioContract({
  adapter: "fake that takes a note",
  findsLostPictures: true,
  takes: "note",
  make: () => new FakeNoteInfographicStudio(),
});

infographicStudioContract({
  adapter: "fake that takes an Outline",
  findsLostPictures: true,
  takes: "outline",
  make: () => new FakeOutlineInfographicStudio(),
});

infographicStudioContract({
  adapter: "fake that never lists what it drew",
  findsLostPictures: false,
  takes: "note",
  make: () => {
    const studio = new FakeNoteInfographicStudio();
    studio.drawing.isLate = true;
    return studio;
  },
});

infographicStudioContract({
  adapter: "OpenAI",
  findsLostPictures: false,
  lostLook: "in-doubt",
  takes: "outline",
  make: (answer) => {
    const { studio, answerWith } = pictureProgramSetup();
    answerWith(() => {
      if (answer === "lost") throw new Error("made-up dropped line");
      return Response.json({
        data: [{ b64_json: Buffer.from(samplePng(3)).toString("base64") }],
      });
    });
    return new OpenAiInfographicStudio(studio);
  },
  yesFor: (run, plan) => {
    const planText = JSON.stringify({
      run: run.text,
      studio: "openai",
      sends: plan.kind === "planned" ? plan.sends : null,
    });
    return { planText, sha256: sha256Of(new TextEncoder().encode(planText)) };
  },
});
