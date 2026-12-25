import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { madeUpConcept, promoteMeme, textIn } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");
const bundleCli = resolve(import.meta.dir, "../dist/agent-content-studio.mjs");

const handInFlags = [
  "--made-with",
  "a drawing app",
  "--source-type",
  "digitalCreation",
] as const;

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function stringListIn(value: unknown, key: string): readonly string[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found.map(String);
}

function envFor(home: string): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: home,
    XDG_STATE_HOME: join(home, "state"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    NO_COLOR: "1",
  };
}

function invokeJson(entry: string, home: string, ...argv: readonly string[]) {
  const ran = Bun.spawnSync([process.execPath, entry, ...argv, "--json"], {
    cwd: home,
    env: envFor(home),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const stdout = ran.stdout.toString();
  const stderr = ran.stderr.toString();
  const raw: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(raw), "result");
  return {
    exitCode: ran.exitCode,
    stderr,
    message: textIn(raw, "message"),
    causeCode: textIn(result, "causeCode"),
    transactionState: textIn(result, "transactionState"),
    data: fieldIn(result, "data"),
  };
}

function samplePng(seed: number): Uint8Array {
  return createPictureBytes({
    width: 4,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
}

async function runSubprocessJourney(entry: string, prefix: string) {
  const home = testFolder(prefix);
  const c1 = join(home, "c1.json");
  const c2 = join(home, "c2.json");
  const c3 = join(home, "c3.json");
  writeFileSync(c1, JSON.stringify(madeUpConcept));
  writeFileSync(
    c2,
    JSON.stringify({ ...madeUpConcept, caption: "Fixed caption two" }),
  );
  writeFileSync(
    c3,
    JSON.stringify({ ...madeUpConcept, caption: "Fixed caption three" }),
  );

  const plan1 = invokeJson(
    entry,
    home,
    "meme",
    "make",
    "plan",
    "--concept",
    c1,
    ...handInFlags,
  );
  expect({ exitCode: plan1.exitCode, stderr: plan1.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  const run1 = textIn(plan1.data, "run");
  const yes1 = stringListIn(plan1.data, "yesCommand");
  mkdirSync(join(home, "state", "agent-content-studio", "hand-in"), {
    recursive: true,
  });
  writeFileSync(textIn(plan1.data, "path"), samplePng(1));
  const made1 = invokeJson(entry, home, ...yes1, "--asked-by", "sam-example");
  expect(made1.causeCode, made1.message).toBe("SUCCESS_COMPLETED");
  expect({ exitCode: made1.exitCode, stderr: made1.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });

  const plan2 = invokeJson(
    entry,
    home,
    "meme",
    "make",
    "plan",
    "--concept",
    c2,
    "--try-again",
    run1,
    ...handInFlags,
  );
  expect(plan2.causeCode, plan2.message).toBe("SUCCESS_UNCHANGED");
  const run2 = textIn(plan2.data, "run");
  expect(run2).toBe(`${run1}-try-2`);
  const yes2 = stringListIn(plan2.data, "yesCommand");
  expect(yes2).toContain("sam-example");
  const wait2 = invokeJson(entry, home, ...yes2);
  expect(wait2.causeCode, wait2.message).toBe("DOMAIN_IMAGE_WAITING");
  writeFileSync(textIn(plan2.data, "path"), samplePng(2));
  const made2 = invokeJson(entry, home, ...yes2);
  expect(made2.causeCode, made2.message).toBe("SUCCESS_COMPLETED");
  expect(made2.message).toContain("try 2");

  const plan3 = invokeJson(
    entry,
    home,
    "meme",
    "make",
    "plan",
    "--concept",
    c3,
    "--try-again",
    run2,
    ...handInFlags,
  );
  expect(plan3.causeCode, plan3.message).toBe("SUCCESS_UNCHANGED");
  const run3 = textIn(plan3.data, "run");
  expect(run3).toBe(`${run1}-try-3`);
  const yes3 = stringListIn(plan3.data, "yesCommand");
  const wait3 = invokeJson(entry, home, ...yes3);
  expect(wait3.causeCode, wait3.message).toBe("DOMAIN_IMAGE_WAITING");
  writeFileSync(textIn(plan3.data, "path"), samplePng(3));
  const made3 = invokeJson(entry, home, ...yes3);
  expect(made3.causeCode, made3.message).toBe("SUCCESS_COMPLETED");

  const looked = invokeJson(entry, home, "meme", "look", run2);
  expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
  expect(fieldIn(looked.data, "tries")).toEqual([
    {
      number: 1,
      run: run1,
      saved: "preview",
      image: textIn(made1.data, "image"),
    },
    {
      number: 2,
      run: run2,
      saved: "preview",
      image: textIn(made2.data, "image"),
    },
    {
      number: 3,
      run: run3,
      saved: "preview",
      image: textIn(made3.data, "image"),
    },
  ]);

  const promotePlan = invokeJson(
    entry,
    home,
    "artifact",
    "promote",
    "plan",
    `art-${run2}`,
  );
  expect(promotePlan.causeCode).toBe("SUCCESS_UNCHANGED");

  const stateRoot = join(home, "state", "agent-content-studio");
  const inProcess = skeleton({
    stateFolder: stateRoot,
    imageStudioPort: (root) =>
      new HandedInImageStudio(join(root, "hand-in"), readBytes),
  });
  const promoted = await promoteMeme(inProcess, `art-${run2}`);
  expect(promoted.causeCode).toBe("SUCCESS_COMPLETED");
  expect(promoted.data).toMatchObject({
    artifact: `art-${run2}`,
    stage: "final",
  });
  expect(inProcess.fakes.keep.puts).toHaveLength(1);
}

describe("subprocess journey and concurrent yeses", () => {
  test("full try-again journey through src/cli.ts and dist/agent-content-studio.mjs with stdin closed", async () => {
    await runSubprocessJourney(sourceCli, "try-cli-src-");
    await runSubprocessJourney(bundleCli, "try-cli-dist-");
  });

  test("two real processes giving two different yeses for one number at the same moment leave one record and refuse the other unchanged", async () => {
    const home = testFolder("try-race-");
    const c1 = join(home, "c1.json");
    const cA = join(home, "cA.json");
    const cB = join(home, "cB.json");
    writeFileSync(c1, JSON.stringify(madeUpConcept));
    writeFileSync(
      cA,
      JSON.stringify({ ...madeUpConcept, caption: "Race caption A" }),
    );
    writeFileSync(
      cB,
      JSON.stringify({ ...madeUpConcept, caption: "Race caption B" }),
    );

    const plan1 = invokeJson(
      sourceCli,
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      c1,
      ...handInFlags,
    );
    const run1 = textIn(plan1.data, "run");
    const yes1 = stringListIn(plan1.data, "yesCommand");
    expect(invokeJson(sourceCli, home, ...yes1).causeCode).toBe(
      "DOMAIN_IMAGE_WAITING",
    );

    const planA = invokeJson(
      sourceCli,
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      cA,
      "--try-again",
      run1,
      ...handInFlags,
    );
    const planB = invokeJson(
      sourceCli,
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      cB,
      "--try-again",
      run1,
      ...handInFlags,
    );
    const run2 = textIn(planA.data, "run");
    expect(textIn(planB.data, "run")).toBe(run2);
    const fpA = textIn(planA.data, "fingerprint");
    const fpB = textIn(planB.data, "fingerprint");
    expect(fpA).not.toBe(fpB);

    const spawnYes = (yes: readonly string[]) =>
      Bun.spawn([process.execPath, sourceCli, ...yes, "--json"], {
        cwd: home,
        env: envFor(home),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

    const procA = spawnYes(stringListIn(planA.data, "yesCommand"));
    const procB = spawnYes(stringListIn(planB.data, "yesCommand"));
    const [outA, outB] = await Promise.all([
      new Response(procA.stdout).text(),
      new Response(procB.stdout).text(),
    ]);
    await Promise.all([procA.exited, procB.exited]);

    const resA: unknown = Reflect.get(Object(JSON.parse(outA)), "result");
    const resB: unknown = Reflect.get(Object(JSON.parse(outB)), "result");
    const causes = [textIn(resA, "causeCode"), textIn(resB, "causeCode")];
    const states = [
      textIn(resA, "transactionState"),
      textIn(resB, "transactionState"),
    ];
    expect(
      causes.filter((code) => code === "DOMAIN_IMAGE_WAITING"),
    ).toHaveLength(1);
    const loserCause = causes.find((code) => code !== "DOMAIN_IMAGE_WAITING");
    expect(["DOMAIN_RUN_USED", "DOMAIN_CHANGE_HELD"]).toContain(
      loserCause ?? "",
    );
    expect(states.filter((state) => state === "unchanged")).toHaveLength(1);

    const recordPath = join(
      home,
      "state",
      "agent-content-studio",
      "catalogue",
      "runs",
      `${run2}.json`,
    );
    const recorded: unknown = JSON.parse(readFileSync(recordPath, "utf8"));
    const recordedSha = textIn(recorded, "requestSha256");
    expect([fpA, fpB]).toContain(recordedSha);

    const loserYes =
      recordedSha === fpA
        ? stringListIn(planB.data, "yesCommand")
        : stringListIn(planA.data, "yesCommand");
    const afterRefusal = invokeJson(sourceCli, home, ...loserYes);
    expect(afterRefusal.causeCode).toBe("DOMAIN_RUN_USED");
    expect(afterRefusal.transactionState).toBe("unchanged");
    expect(afterRefusal.message).toContain("--try-again");
    expect(
      textIn(JSON.parse(readFileSync(recordPath, "utf8")), "requestSha256"),
    ).toBe(recordedSha);
  });
});
