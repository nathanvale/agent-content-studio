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
  () =>
    new FakeCredentials(new Map([["publish-origin", secret]]), {
      programs: new Map([
        [
          "noop-program",
          {
            command: [
              process.execPath,
              "-e",
              "process.stdout.write(process.env.TEST_SECRET ?? '')",
            ],
            workingFolder: process.cwd(),
            home: process.cwd(),
            envKey: "TEST_SECRET",
            limitMilliseconds: 2000,
          },
        ],
      ]),
    }),
  {
    credential: "publish-origin",
    secret,
    program: "noop-program",
    ruleLimitMilliseconds: 2000,
  },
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
