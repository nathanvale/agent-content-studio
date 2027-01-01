import { describe, expect, test } from "bun:test";
import {
  causeIn,
  isPinned,
  jobsIn,
  limitEndIn,
  madeIn,
  notebooksIn,
  isLimitAnswer,
  sourcesIn,
} from "../src/notebooklm/answers.ts";
import { madeUpJobOutput } from "./support/fakes/notebook-nlm.ts";

const out = (name: Parameters<typeof madeUpJobOutput>[0]) =>
  madeUpJobOutput(name).stdout;

describe("made-up nlm 0.20.3 answers, written from its source and not recorded", () => {
  test("only the pinned version is the pinned version, in colour or not", () => {
    expect(isPinned(out("version"), "0.20.3")).toBe(true);
    expect(isPinned("\u001b[1mnlm version 0.20.3\u001b[0m\n", "0.20.3")).toBe(
      true,
    );
    expect(isPinned(out("old-version"), "0.20.3")).toBe(false);
  });

  test("Notebooks, Sources and what was made are read by id and name", () => {
    expect(notebooksIn(out("notebooks"))).toEqual([
      { id: "made-up-notebook-01", title: "Content Studio made-up-run" },
      { id: "made-up-notebook-02", title: "Rock pools" },
    ]);
    expect(
      sourcesIn(out("sources"))?.map(({ id, state }) => [id, state]),
    ).toEqual([
      ["made-up-source-01", "ready"],
      ["made-up-source-02", "reading"],
    ]);
    expect(madeIn(out("notebook-made"), "notebook_id")).toBe(
      "made-up-notebook-01",
    );
    expect(madeIn(out("source-added"), "source_id")).toBe("made-up-source-01");
    expect(madeIn(out("job-started"), "artifact_id")).toBe("made-up-job-01");
  });

  test("Jobs of one type are listed with a Job whose type is unknown, and never one that was only suggested", () => {
    expect(jobsIn(out("jobs"), "infographic")).toEqual([
      { id: "made-up-job-01", state: "completed" },
      { id: "made-up-job-03", state: "failed" },
      { id: "made-up-job-04", state: "running" },
      { id: "made-up-job-05", state: "running" },
    ]);
    expect(jobsIn(out("jobs-none"), "infographic")).toEqual([]);
  });

  test.each([
    "",
    "{}",
    "null",
    '[{"id":"--style","title":"x","artifact_id":"--style","type":"infographic","status":"completed"}]',
    '[{"title":"no id"}]',
    out("not-json"),
  ])("a list that cannot be read is never an empty list: %s", (stdout) => {
    expect(notebooksIn(stdout)).toBeUndefined();
    expect(sourcesIn(stdout)).toBeUndefined();
    expect(jobsIn(stdout, "infographic")).toBeUndefined();
  });

  test("only a clear limit is a limit", () => {
    expect(isLimitAnswer(out("limit"))).toBe(true);
    for (const name of ["rejected", "no-clear-answer", "not-json"] as const)
      expect(isLimitAnswer(out(name))).toBe(false);
  });

  test("an error is one line with no account in it", () => {
    expect(causeIn(out("signed-out-error"), "")).toBe(
      "Authentication expired for <an account>",
    );
    expect(
      causeIn("", "\u001b[31mError:\u001b[0m made-up\nstudio@example.com.\n"),
    ).toBe("Error: made-up <an account>");
    expect(causeIn(out("not-json"), "")).toBe(
      "Error: Profile 'made-up' not found",
    );
    expect(causeIn(" . ", "")).toBeUndefined();
  });

  test.each([
    ["usage-both", "2027-01-05T03:00:00.000Z"],
    ["usage-rolling", "2027-01-02T03:00:00.000Z"],
    ["usage-unknown", null],
    ["usage-left", null],
    ["not-json", null],
  ] as const)("the limit in %s ends at %s", (name, until) => {
    expect(limitEndIn(out(name))).toBe(until);
  });
});
