import { FakeCredentials } from "./support/fakes/credentials.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { FakePublish } from "./support/fakes/publish.ts";
import { FakeSignIn } from "./support/fakes/sign-in.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import {
  credentialsContract,
  keepContract,
  publishContract,
  signInContract,
} from "./support/contracts/other-ports.ts";
import { studioContract } from "./support/contracts/studio.ts";

const secret = "made-up-contract-secret-77";

studioContract({
  adapter: "fake",
  make: ({ loseCreateReply }) => {
    const port = new FakeStudio({
      ticksToComplete: 2,
      loseCreateReplies: loseCreateReply ? 1 : 0,
    });
    return {
      port,
      advance: () => {
        port.tick();
        return Promise.resolve();
      },
    };
  },
  maximumPolls: 10,
});
signInContract("fake", () => new FakeSignIn());
credentialsContract(
  "fake",
  () => new FakeCredentials(new Map([["publish-origin", secret]])),
  { credential: "publish-origin", secret },
);
publishContract(
  "fake",
  () => ({
    port: new FakePublish(["test"], secret),
    credentials: new FakeCredentials(new Map([["publish-origin", secret]])),
  }),
  "test",
);
keepContract("fake", () => new FakeKeep());
