import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  fieldIn,
  handInFlags,
  madeUpConcept,
  promoteMeme,
  samplePng,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");
const bundleCli = resolve(import.meta.dir, "../dist/agent-content-studio.mjs");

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

function journeyFor(prefix: string) {
  const home = testFolder(prefix);
  const studio = skeleton({
    stateFolder: join(home, "state", "agent-content-studio"),
    imageStudioPort: (root) =>
      new HandedInImageStudio(join(root, "hand-in"), readBytes),
  });
  return { home, studio };
}

type Journey = ReturnType<typeof journeyFor>;

function planCommand(
  { home }: Journey,
  caption: string,
  earlierTry?: string,
): readonly string[] {
  const path = join(home, `${caption.replaceAll(" ", "-")}.json`);
  writeFileSync(path, JSON.stringify({ ...madeUpConcept, caption }));
  return [
    "meme",
    "make",
    "plan",
    "--concept",
    path,
    ...(earlierTry === undefined ? [] : ["--try-again", earlierTry]),
    ...handInFlags,
  ];
}

function handIn({ studio }: Journey, path: string, seed: number): void {
  mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
  writeFileSync(path, samplePng(seed));
}

async function waitingTry(
  journey: Journey,
  caption: string,
  earlierTry?: string,
) {
  const plan = await journey.studio.run(
    planCommand(journey, caption, earlierTry),
  );
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  const yes = [
    ...stringListIn(plan.data, "yesCommand"),
    ...(earlierTry === undefined ? ["--asked-by", "sam-example"] : []),
  ];
  const waiting = await journey.studio.run(yes);
  expect(waiting.causeCode, waiting.message).toBe("DOMAIN_IMAGE_WAITING");
  return {
    run: textIn(plan.data, "run"),
    path: textIn(plan.data, "path"),
    yes,
  };
}

async function savedTries(journey: Journey, count: number) {
  const tries: { readonly run: string; readonly image: string }[] = [];
  while (tries.length < count) {
    const number = tries.length + 1;
    const { run, path, yes } = await waitingTry(
      journey,
      `Saved caption ${String(number)}`,
      tries.at(-1)?.run,
    );
    handIn(journey, path, number);
    const made = await journey.studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    tries.push({ run, image: textIn(made.data, "image") });
  }
  return tries;
}

describe.each([
  ["src/cli.ts", sourceCli],
  ["dist/agent-content-studio.mjs", bundleCli],
])("a try-again journey through %s with stdin closed", (_name, entry) => {
  test("the first try saves with nothing on stderr, and its own run name can be tried again by the same person", () => {
    const journey = journeyFor("try-first-");
    const { home } = journey;
    const plan = invokeJson(
      entry,
      home,
      ...planCommand(journey, madeUpConcept.caption),
    );
    expect({ exitCode: plan.exitCode, stderr: plan.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    handIn(journey, textIn(plan.data, "path"), 1);
    const made = invokeJson(
      entry,
      home,
      ...stringListIn(plan.data, "yesCommand"),
      "--asked-by",
      "sam-example",
    );
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    expect({ exitCode: made.exitCode, stderr: made.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    const run = textIn(plan.data, "run");
    const again = invokeJson(
      entry,
      home,
      ...planCommand(journey, "Fixed caption", run),
    );
    expect(again.causeCode, again.message).toBe("SUCCESS_UNCHANGED");
    expect(textIn(again.data, "run")).toBe(`${run}-try-2`);
    expect(stringListIn(again.data, "yesCommand")).toContain("sam-example");
  });

  test.each([2, 3])(
    "try %d keeps who asked, waits for its picture, then saves it",
    async (number) => {
      const journey = journeyFor("try-next-");
      const { home } = journey;
      const earlier = await savedTries(journey, number - 1);
      const plan = invokeJson(
        entry,
        home,
        ...planCommand(journey, "Fixed caption", earlier.at(-1)?.run),
      );
      expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
      expect(textIn(plan.data, "run")).toBe(
        `${earlier[0]?.run ?? ""}-try-${String(number)}`,
      );
      const yes = stringListIn(plan.data, "yesCommand");
      expect(yes).toContain("sam-example");
      const waiting = invokeJson(entry, home, ...yes);
      expect(waiting.causeCode, waiting.message).toBe("DOMAIN_IMAGE_WAITING");
      handIn(journey, textIn(plan.data, "path"), number);
      const made = invokeJson(entry, home, ...yes);
      expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
      expect(made.message).toContain(`try ${String(number)}`);
    },
  );

  test("meme look on the second try lists all three, the last saved by a real process", async () => {
    const journey = journeyFor("try-look-");
    const { home } = journey;
    const earlier = await savedTries(journey, 2);
    const second = earlier[1]?.run ?? "";
    const third = await waitingTry(journey, "Looked caption", second);
    handIn(journey, third.path, 3);
    const made = invokeJson(entry, home, ...third.yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");

    const looked = invokeJson(entry, home, "meme", "look", second);
    expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "tries")).toEqual(
      [...earlier, { run: third.run, image: textIn(made.data, "image") }].map(
        ({ run, image }, index) => ({
          number: index + 1,
          run,
          saved: "preview",
          image,
        }),
      ),
    );
  });

  test("a try saved by a real process becomes final while a later try waits", async () => {
    const journey = journeyFor("try-promote-");
    const { home, studio } = journey;
    const [first] = await savedTries(journey, 1);
    const second = await waitingTry(journey, "Promoted caption", first?.run);
    handIn(journey, second.path, 2);
    const made = invokeJson(entry, home, ...second.yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");

    await waitingTry(journey, "Later caption", second.run);
    const artifact = `art-${second.run}`;
    const plan = invokeJson(
      entry,
      home,
      "artifact",
      "promote",
      "plan",
      artifact,
    );
    expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
    const promoted = await promoteMeme(studio, artifact);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    expect(promoted.data).toMatchObject({ artifact, stage: "final" });
    expect(studio.fakes.keep.puts).toHaveLength(1);
  });
});

describe("concurrent yeses", () => {
  test("two real processes giving two different yeses for one number at the same moment leave one record and refuse the other unchanged", async () => {
    const journey = journeyFor("try-race-");
    const { home, studio } = journey;
    const first = await waitingTry(journey, madeUpConcept.caption);
    const planA = await studio.run(
      planCommand(journey, "Race caption A", first.run),
    );
    const planB = await studio.run(
      planCommand(journey, "Race caption B", first.run),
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
