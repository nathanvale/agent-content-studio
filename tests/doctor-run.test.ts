import { expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";

const endsInDoctor: unknown = expect.stringMatching(
  / agent-content-studio doctor$/,
);

test("a Setup check still running at the run's cap gives unknown with a wait repair, its look's signal aborts, and the other checks keep their results", async () => {
  const signals: AbortSignal[] = [];
  const report = await runChecks(
    [
      {
        id: "tools.pinned",
        requires: [],
        look: () =>
          Promise.resolve({ status: "pass", cause: "ok", repair: null }),
      },
      {
        id: "packages.locked",
        requires: ["tools.pinned"],
        look: (signal) => {
          signals.push(signal);
          return new Promise<never>(() => undefined);
        },
      },
    ],
    new AbortController().signal,
    { runMilliseconds: 50 },
  );
  const seen: unknown = {
    report,
    aborted: signals.map((signal) => signal.aborted),
  };
  expect(seen).toEqual({
    report: {
      status: "unknown",
      checks: [
        {
          id: "tools.pinned",
          port: "tools",
          status: "pass",
          cause: "ok",
          repair: null,
        },
        {
          id: "packages.locked",
          port: "packages",
          status: "unknown",
          cause:
            "packages.locked did not finish within Doctor's 0.05-second run cap",
          repair: {
            applicability: "wait",
            action: endsInDoctor,
          },
        },
      ],
    },
    aborted: [true],
  });
});
