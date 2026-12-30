import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { withSpendingLock } from "../src/spending/lock.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  fieldIn,
  planMeme,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

async function readyStudio() {
  const fake = new FakeImageStudio();
  const studio = skeleton({ imageStudio: fake });
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio);
  const catalogue = join(studio.stateRoot, "catalogue");
  return { fake, studio, run, yes, catalogue };
}

const moneyFile = (catalogue: string) =>
  join(catalogue, "spending", "spending.json");

describe("a picture that was paid for is never lost to a money problem", () => {
  test.each([
    {
      what: "the money file is damaged",
      damaged: moneyFile,
      named: "catalogue/spending/spending.json",
    },
    {
      what: "another Run record is damaged",
      damaged: (catalogue: string) => join(catalogue, "runs", "run-other.json"),
      named: "catalogue/runs/run-other.json",
    },
  ])(
    "when $what while it is drawn, the picture is saved, the message says the cost is still held, and the next picture after the repair settles it",
    async ({ damaged, named }) => {
      const { fake, studio, yes, catalogue } = await readyStudio();
      const path = damaged(catalogue);
      let good: string | null = null;
      fake.onSend = () => {
        good =
          path === moneyFile(catalogue) ? readFileSync(path, "utf8") : null;
        writeFileSync(path, "{");
      };
      const made = await studio.run(yes);
      expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
      expect(lstatSync(textIn(made.data, "image")).isFile()).toBe(true);
      expect(made.message).toContain("not settled");
      expect(made.message).toContain(named);

      if (good === null) rmSync(path);
      else writeFileSync(path, good);
      const held = await studio.run(["spending", "show"]);
      expect(fieldIn(held.data, "heldUsCents")).toBe(7);
      fake.onSend = undefined;
      const next = await studio.run((await planMeme(studio)).yes);
      expect(next.causeCode, next.message).toBe("SUCCESS_COMPLETED");
      expect(next.message).not.toContain("not settled");
      const settled = await studio.run(["spending", "show"]);
      expect(fieldIn(settled.data, "heldUsCents")).toBe(0);
      expect(fieldIn(settled.data, "spentUsCents")).toBe(12.8);
      expect(fake.sent.length).toBe(2);
    },
  );
});

test("after a reset, a saved picture whose cost is not settled yet does not stop the next one", async () => {
  const fake = new FakeImageStudio();
  const studio = skeleton({ imageStudio: fake });
  await setTestSpendingCap(studio.stateRoot);
  fake.answer = {
    kind: "failed",
    causeCode: "server-error",
    message: "made up",
    sent: true,
    paid: "no",
    usage: null,
  };
  for (let count = 0; count < 3; count += 1)
    await studio.run((await planMeme(studio)).yes);
  const reset = await studio.run(["spending", "reset", "plan"]);
  expect(
    (await studio.run(stringListIn(reset.data, "yesCommand"))).causeCode,
  ).toBe("SUCCESS_COMPLETED");

  fake.answer = undefined;
  const stray = join(studio.stateRoot, "catalogue", "runs", "run-other.json");
  fake.onSend = () => {
    writeFileSync(stray, "{");
  };
  const first = await studio.run((await planMeme(studio)).yes);
  expect(first.causeCode, first.message).toBe("SUCCESS_COMPLETED");
  expect(first.message).toContain("not settled");
  rmSync(stray);
  fake.onSend = undefined;

  const { plan, yes } = await planMeme(studio);
  expect(plan.message).not.toContain("still open");
  const second = await studio.run(yes);
  expect(second.causeCode, second.message).toBe("SUCCESS_COMPLETED");
});

test.each([".DS_Store", ".run-test-9.json.tmp-cut-short"])(
  "a hidden file %s in the Runs folder is no Run record and stops no picture",
  async (name) => {
    const { studio, yes, catalogue } = await readyStudio();
    mkdirSync(join(catalogue, "runs"), { recursive: true });
    writeFileSync(join(catalogue, "runs", name), "x");
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  },
);

test("a refusal after the Run was recorded says so, names the reason, and asks for no picture", async () => {
  const { fake, studio, run, yes, catalogue } = await readyStudio();
  const realLook = fake.look.bind(fake);
  let looks = 0;
  fake.look = (key) => {
    looks += 1;
    if (looks === 2) writeFileSync(moneyFile(catalogue), "{");
    return realLook(key);
  };
  const made = await studio.run(yes);
  expect(lstatSync(join(catalogue, "runs", `${run}.json`)).isFile()).toBe(true);
  expect(made.causeCode, made.message).toBe("DOMAIN_CHANGE_PARTIAL");
  expect(made.message).toContain("catalogue/spending/spending.json");
  expect(made.message).toContain("No picture was asked for");
  expect(fake.sent.length).toBe(0);
});

test("a spending folder that is a link is refused, and the folder it points at keeps its permissions", async () => {
  const home = testFolder("spend-link-");
  const elsewhere = join(home, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o755 });
  const root = join(home, "catalogue");
  mkdirSync(root);
  symlinkSync(elsewhere, join(root, "spending"));
  const changed = await withSpendingLock(
    root,
    { now: () => 0, wait: () => Promise.resolve(), timeZone: "UTC" },
    new AbortController().signal,
    () => Promise.resolve({ ok: true, value: "went in" }),
  );
  expect(changed).toMatchObject({
    ok: false,
    causeCode: "DOMAIN_SPENDING_UNREADABLE",
  });
  expect(lstatSync(elsewhere).mode & 0o777).toBe(0o755);
});

test("a picture whose Run record was lost is saved again and its real cost is written back", async () => {
  const { fake, studio, run, yes, catalogue } = await readyStudio();
  await studio.run(yes);
  rmSync(join(catalogue, "runs", `${run}.json`));
  rmSync(join(catalogue, "artifacts", `art-${run}.json`));
  rmSync(join(catalogue, "artifacts", `art-${run}.preview.png`));
  const again = await studio.run(yes);
  expect(again.causeCode, again.message).toBe("SUCCESS_COMPLETED");
  const shown = await studio.run(["spending", "show"]);
  expect(fieldIn(shown.data, "spentUsCents")).toBe(6.4);
  expect(fake.sent.length).toBe(1);
});

test("the Plan says a picture would be refused while another Run is at work", async () => {
  const { fake, studio, yes } = await readyStudio();
  const gate = fake.holdNextDraw();
  const first = studio.run(yes);
  await gate.reached;
  const { plan } = await planMeme(studio);
  expect(plan.message).toContain("currently drawing");
  expect(textIn(fieldIn(plan.data, "spending"), "wouldRefuse")).toContain(
    "currently drawing",
  );
  gate.release();
  await first;
});

test("a picture is saved when its Run record cannot be written while the cost is settled", async () => {
  const { fake, studio, yes, catalogue } = await readyStudio();
  const runs = join(catalogue, "runs");
  fake.onSend = () => chmodSync(runs, 0o500);
  const made = await studio.run(yes);
  chmodSync(runs, 0o700);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  expect(lstatSync(textIn(made.data, "image")).isFile()).toBe(true);
  expect(made.message).toContain("not settled");
  const held = await studio.run(["spending", "show"]);
  expect(fieldIn(held.data, "heldUsCents")).toBe(7);
});
