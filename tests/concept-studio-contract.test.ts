import { FakeConceptStudio } from "./support/fakes/concept-studio.ts";
import { conceptStudioContract } from "./support/contracts/concept-studio.ts";
import type { ProviderReply } from "./support/contracts/concept-studio.ts";

type Answer = ConstructorParameters<typeof FakeConceptStudio>[0];

const answers: Readonly<Record<ProviderReply, Answer>> = {
  picture: undefined,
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

conceptStudioContract({
  adapter: "fake",
  make: (reply) => {
    const port = new FakeConceptStudio(answers[reply]);
    return {
      port,
      reopen: () => port.reopen(),
      sentCount: () => port.sent.length,
      holdNextDraw: () => port.holdNextDraw(),
    };
  },
});
