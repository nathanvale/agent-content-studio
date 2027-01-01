import { expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import {
  createSentRecord,
  recordNotSent,
  sentStateOf,
} from "../src/catalogue/sent-record.ts";
import { testFolder } from "./support/test-folder.ts";

const containing = (text: string): unknown => expect.stringContaining(text);

function runKey(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

const run = runKey("low-tide");
const requestSha256 = "a".repeat(64);
const studio = "fake-note-studio";

function opened() {
  const catalogue = new Catalogue(testFolder("sent-record-"));
  const folder = join(catalogue.root, "sent");
  const numbered = (number: number, forRun = run) => ({
    run: forRun,
    number,
    requestSha256,
    studio,
  });
  return {
    catalogue,
    folder,
    send: (number: number, forRun = run) =>
      createSentRecord(catalogue.root, numbered(number, forRun)),
    notSent: (
      number: number,
      cause: "limit" | "sign-in" | "not-taken" = "limit",
    ) => recordNotSent(catalogue.root, numbered(number), cause),
    look: (forRun = run) => sentStateOf(catalogue, forRun),
  };
}

async function twoSent() {
  const made = opened();
  await made.send(1);
  await made.notSent(1);
  await made.send(2);
  return made;
}

test("a request is sent once: the second create answers exists and changes nothing", async () => {
  const { folder, send, look } = opened();
  expect(await look()).toEqual({ kind: "not-sent", number: 1 });
  expect(await send(1)).toBe("created");
  const path = join(folder, "low-tide.1.json");
  const before = readFileSync(path, "utf8");
  expect(JSON.parse(before)).toEqual({
    run: "low-tide",
    number: 1,
    requestSha256,
    studio,
  });
  expect(await send(1)).toBe("exists");
  expect(readFileSync(path, "utf8")).toBe(before);
  expect(await look()).toEqual({
    kind: "sent",
    record: { run, number: 1, requestSha256, studio },
  });
});

test("of many commands that send at the same moment, one is told created", async () => {
  const { send } = opened();
  const answers = await Promise.all(Array.from({ length: 12 }, () => send(1)));
  expect(answers.filter((answer) => answer === "created")).toHaveLength(1);
});

test("only a record that the request was not sent lets the next one go", async () => {
  const { folder, look, notSent } = await twoSent();
  expect(await look()).toMatchObject({ kind: "sent", record: { number: 2 } });
  await notSent(2);
  expect(await look()).toEqual({ kind: "not-sent", number: 3 });
  expect(readdirSync(folder).toSorted()).toEqual([
    "low-tide.1.json",
    "low-tide.1.not-sent.json",
    "low-tide.2.json",
    "low-tide.2.not-sent.json",
  ]);
});

test("the records of another Run change nothing for this one", async () => {
  const { look, send } = opened();
  const other = runKey("low-tide-two");
  await send(1, other);
  expect(await look()).toEqual({ kind: "not-sent", number: 1 });
  expect(await look(other)).toMatchObject({ kind: "sent" });
});

test.each(["limit", "sign-in", "not-taken"] as const)(
  "a closing record with cause %s lets the next request go",
  async (cause) => {
    const { send, notSent, look } = opened();
    await send(1);
    await notSent(1, cause);
    expect(await look()).toEqual({ kind: "not-sent", number: 2 });
  },
);

const sentText = (change: object) =>
  JSON.stringify({
    run: "low-tide",
    number: 1,
    requestSha256,
    studio,
    ...change,
  });

test.each<[string, (folder: string) => void, string]>([
  [
    "an earlier sent record is gone",
    (folder) => rmSync(join(folder, "low-tide.1.json")),
    "low-tide.1.json is missing",
  ],
  [
    "the newest sent record is gone and only its answer is left",
    (folder) =>
      renameSync(
        join(folder, "low-tide.2.json"),
        join(folder, "low-tide.2.not-sent.json"),
      ),
    "low-tide.2.json is missing",
  ],
  [
    "a sent record is not JSON",
    (folder) => writeFileSync(join(folder, "low-tide.1.json"), "{"),
    "is not UTF-8 JSON",
  ],
  [
    "a sent record names another Run",
    (folder) =>
      writeFileSync(
        join(folder, "low-tide.1.json"),
        sentText({ run: "high-tide" }),
      ),
    "low-tide.1.json is not a sent record of Run low-tide",
  ],
  [
    "a sent record holds another number",
    (folder) =>
      writeFileSync(join(folder, "low-tide.1.json"), sentText({ number: 2 })),
    "low-tide.1.json is not a sent record of Run low-tide",
  ],
  [
    "a sent record has a field nobody knows",
    (folder) =>
      writeFileSync(join(folder, "low-tide.1.json"), sentText({ more: true })),
    "low-tide.1.json is not a sent record of Run low-tide",
  ],
  [
    "the answer before the newest one is gone",
    (folder) => rmSync(join(folder, "low-tide.1.not-sent.json")),
    "low-tide.1.not-sent.json does not say that the request was not sent",
  ],
  [
    "an answer has no cause",
    (folder) =>
      writeFileSync(
        join(folder, "low-tide.1.not-sent.json"),
        JSON.stringify({ run: "low-tide", number: 1, causeCode: "" }),
      ),
    "low-tide.1.not-sent.json does not say that the request was not sent",
  ],
  [
    "an answer names a cause the code never writes",
    (folder) =>
      writeFileSync(
        join(folder, "low-tide.1.not-sent.json"),
        JSON.stringify({ run: "low-tide", number: 1, causeCode: "made-up" }),
      ),
    "low-tide.1.not-sent.json does not say that the request was not sent",
  ],
  [
    "an answer is for another number",
    (folder) =>
      writeFileSync(
        join(folder, "low-tide.1.not-sent.json"),
        JSON.stringify({ run: "low-tide", number: 2, causeCode: "limit" }),
      ),
    "low-tide.1.not-sent.json does not say that the request was not sent",
  ],
])("nothing may be sent when %s", async (_title, damage, reason) => {
  const { folder, look } = await twoSent();
  damage(folder);
  const state = await look();
  if (state.kind !== "unreadable") throw new Error(`Got ${state.kind}.`);
  expect(state.reason).toContain(reason);
  expect(state.reason).toContain("Nothing is sent while this cannot be read");
});

test("nothing may be sent when the folder of sent records cannot be listed", async () => {
  const { catalogue, folder, look } = opened();
  mkdirSync(catalogue.root, { recursive: true });
  writeFileSync(folder, "not a folder");
  expect(await look()).toMatchObject({
    kind: "unreadable",
    reason: containing("catalogue/sent cannot be listed (ENOTDIR)"),
  });
});
