import type { Check, CheckReport } from "../doctor/rules.ts";

const notSetUp: CheckReport = {
  status: "not set up",
  cause:
    "No Publish Adapter is configured, so Publish is an Extra nobody has asked for yet.",
  repair: {
    applicability: "none",
    action:
      "Nothing to do now: Publish runs on the first episode publish, agent-content-studio episode publish <artifact> --feed <name>",
  },
};

const configured: CheckReport = {
  status: "pass",
  cause:
    "A Publish Adapter is configured; publish.ready checks only that, not the origin or its Credential.",
  repair: null,
};

export function publishChecks(adapter: "ready" | "missing"): readonly Check[] {
  const report = adapter === "ready" ? configured : notSetUp;
  return [
    {
      id: "publish.ready",
      requires: [],
      look: () => Promise.resolve(report),
    },
  ];
}
