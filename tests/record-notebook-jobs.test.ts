import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordNotebookJobs } from "../scripts/record-notebook-jobs.ts";
import { jobsIn, madeIn } from "../src/notebooklm/answers.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { notebookNlmProgram } from "./support/fakes/notebook-nlm.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(60_000);

const { record } = recordNotebookJobs;

function madeUpHost(script: Parameters<typeof notebookNlmProgram>[0] = {}) {
  const { fake, path } = notebookNlmProgram(script);
  const fixtures = testFolder("record-notebook-jobs-");
  const lines: string[] = [];
  const file = join(fixtures, "recorded-jobs-0.20.3.json");
  return {
    fake,
    file,
    lines,
    outputs: (): object => {
      const outputs = fieldOf(
        JSON.parse(readFileSync(file, "utf8")),
        "outputs",
      );
      if (typeof outputs !== "object" || outputs === null)
        throw new Error("Nothing was recorded.");
      return outputs;
    },
    host: {
      env: { PATH: process.env.PATH },
      nlm: path,
      fixtures,
      say: (text: string) => {
        lines.push(text);
      },
      wait: () => undefined,
    },
  };
}

test("with a made-up nlm only, it records one Job from start to picture, marked recorded, and says what stays behind", () => {
  const place = madeUpHost({ looksUntilDone: 2, usage: "usage-both" });
  place.fake.addNotebook("A private Notebook");
  expect(record(place.host)).toBe(0);
  const outputs = place.outputs();
  expect(Object.keys(outputs)).toEqual([
    "version",
    "usage-before",
    "notebook-made",
    "notebooks",
    "source-added",
    "sources",
    "jobs-none",
    "job-started",
    "jobs-running",
    "usage-after",
    "jobs-ended",
    "downloaded",
  ]);
  expect(
    Object.values(outputs).every(
      (output) => fieldOf(output, "recorded") === true,
    ),
  ).toBe(true);
  expect(readFileSync(place.file, "utf8")).not.toContain("A private Notebook");
  expect(readFileSync(place.file, "utf8")).not.toContain("NotAReal");
  expect(
    JSON.parse(String(fieldOf(fieldOf(outputs, "usage-before"), "stdout"))),
  ).toEqual({
    windows: ["rolling", "weekly"].map((window) => ({
      window,
      percent_used: 0,
      percent_remaining: 0,
      resets_at: "0000-00-00T00:00:00+00:00",
    })),
    tier: "hidden",
  });
  const stdoutOf = (name: string) =>
    String(fieldOf(fieldOf(outputs, name), "stdout"));
  const started = madeIn(stdoutOf("job-started"), "artifact_id");
  expect(started).toStartWith("made-up-id-");
  expect(jobsIn(stdoutOf("jobs-ended"), "infographic")).toEqual([
    { id: String(started), state: "completed" },
  ]);
  expect(place.fake.jobs).toHaveLength(1);
  expect(place.lines.join("")).toContain("a whole PNG");
  expect(place.lines.join("")).toContain("delete it at");
});

test.each([
  [
    { create: "limit" },
    "no Job id came back; a picture may have started, so look in the Notebook before recording again",
  ],
  [{ sourceAdd: "failed" }, "the made-up note was not added"],
  [
    { notebookCreate: "lost-answer" },
    "no Notebook id came back; a Notebook may have been made, so look in NotebookLM before recording again",
  ],
  [{ ending: "failed" }, "the picture was not finished"],
  [{ download: "failed" }, "the picture was not downloaded"],
  [{ download: "broken" }, "does not take the picture"],
] as const)("with %o it records what it got and stops", (script, ending) => {
  const place = madeUpHost(script);
  expect(record(place.host)).toBe(0);
  expect(place.lines.join("")).toContain(ending);
  expect(existsSync(place.file)).toBe(true);
});

test("plain text and errors that nlm prints are never recorded, as they can name a private profile", () => {
  const place = madeUpHost({ sourceAdd: "failed" });
  expect(record(place.host)).toBe(0);
  expect(fieldOf(place.outputs(), "source-added")).toMatchObject({
    exitCode: 1,
    stdout: "not JSON\n",
    stderr: "",
  });
  expect(readFileSync(place.file, "utf8")).not.toContain("Profile");
});

test("another nlm version, or none, is refused before anything is sent", () => {
  const place = madeUpHost({ version: "old-version" });
  expect(() => record(place.host)).toThrow("not version 0.20.3");
  expect(place.fake.calls).toEqual([["--version"]]);
  expect(() => record({ ...place.host, nlm: null })).toThrow("missing");
  expect(existsSync(place.file)).toBe(false);
});
