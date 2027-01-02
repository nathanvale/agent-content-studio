import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { openAiInfographicStudioFor } from "../src/commands/image-studio-wiring.ts";
import { sha256Of } from "../src/keep/rules.ts";
import {
  keepYes,
  keyMessage,
  madeUpOutline,
  noteText,
} from "./support/infographic.ts";
import {
  fieldIn,
  samplePng,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import {
  readRecordedRequests,
  writeNetworkPlan,
  type FakeNetworkStep,
} from "./support/picture-program-plan.ts";
import { pictureProgramTestEntryPath } from "./support/picture-program-test-entry.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const madeUpKey = "made-up-image-key";
const picture = samplePng(3);
const drawn: FakeNetworkStep = {
  kind: "response",
  status: 200,
  bodyText: JSON.stringify({
    data: [{ b64_json: Buffer.from(picture).toString("base64") }],
  }),
};
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function openAi(step: FakeNetworkStep = drawn) {
  const folder = testFolder("infographic-openai-");
  const network = join(folder, "network");
  const credentials = join(folder, "credentials");
  writeNetworkPlan(network, { expectedKey: madeUpKey, steps: [step] });
  const cli = skeleton({
    openAiInfographicStudio: (stateRoot) => {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(stateRoot, "settings.json"),
        JSON.stringify({ "picture-program": "/a/system/picture-program" }),
      );
      return openAiInfographicStudioFor(stateRoot, credentials);
    },
  });
  folders.push(folder, cli.home);
  const pictures = join(cli.stateRoot, "pictures");
  const program = `env -i HOME="$HOME" OPENAI_API_KEY='${madeUpKey}' '${process.execPath}' '${pictureProgramTestEntryPath}' '${network}'`;
  const credentialsSay = (causeCode: string, before = ":") => {
    writeFileSync(
      credentials,
      `#!/bin/sh\ncd '${pictures}' && ${before}\nprintf '%s' '${JSON.stringify({ message: "The rule said no.", result: { causeCode, repairAction: "Approve the rule." } })}'\n`,
    );
    chmodSync(credentials, 0o755);
  };
  credentialsSay("SUCCESS_COMPLETED", program);
  const write = (name: string, text: string) => {
    writeFileSync(join(cli.home, name), text);
  };
  write("tides.md", noteText);
  write("outline.json", JSON.stringify(madeUpOutline));
  return {
    ...cli,
    write,
    pictures,
    refuse: () => credentialsSay("DOMAIN_CREDENTIALS_UNAPPROVED"),
    allow: () => credentialsSay("SUCCESS_COMPLETED", program),
    vanish: () =>
      credentialsSay(
        "SUCCESS_COMPLETED",
        `${program}; mv '${join(pictures, "run-test-1")}' '${join(folder, "moved")}'`,
      ),
    requests: () => readRecordedRequests(network),
    plan: (source = "tides.md", ...flags: readonly string[]) =>
      cli.run([
        "infographic",
        "make",
        "plan",
        "--studio",
        "openai",
        "--source",
        source,
        "--outline",
        "outline.json",
        ...flags,
      ]),
  };
}

async function capped(step?: FakeNetworkStep) {
  const studio = openAi(step);
  await setTestSpendingCap(studio.stateRoot);
  const planned = await studio.plan();
  return { ...studio, planned, yes: stringListIn(planned.data, "yesCommand") };
}

const instructions = [
  "Draw one finished infographic with a clear reading direction, white space and strong contrast.",
  'Letter each takeaway\'s words exactly as written after "words:", beside its own picture, without quote marks around them; draw a quote mark only where the words themselves have one, and leave the labels out of the picture.',
  "The double quotes around the caption only show where it starts and ends; leave them out of the picture.",
  "Make the caption the largest words. Add no other words, numbers, logos or signatures.",
  "Give every picture a moderate amount of detail.",
  'Letter this caption in the picture, exactly as written: "Low tide is the best time to look for crabs."',
];

const wholeBody = {
  model: "gpt-image-2.6-sunburst",
  prompt: `Draw one finished infographic with a clear reading direction, white space and strong contrast.
Letter each takeaway's words exactly as written after "words:", beside its own picture, without quote marks around them; draw a quote mark only where the words themselves have one, and leave the labels out of the picture.
The double quotes around the caption only show where it starts and ends; leave them out of the picture.
Make the caption the largest words. Add no other words, numbers, logos or signatures.
Give every picture a moderate amount of detail.
Layout: one column, top to bottom
Takeaway 1 words: Look under rocks
Takeaway 1 picture: a crab under a rock
Takeaway 2 words: Go at low tide
Takeaway 2 picture: a beach with rock pools
Letter this caption in the picture, exactly as written: "Low tide is the best time to look for crabs."`,
  size: "1024x1536",
  quality: "medium",
  n: 1,
  output_format: "png",
  moderation: "auto",
};

describe("the Plan for OpenAI", () => {
  test("it shows the words, the layout, the note's own words, the fixed instructions, the cost and what is left of the cap, and starts nothing", async () => {
    const { planned, requests, pictures } = await capped();
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
    for (const part of [
      "Plan: openai gets the Outline without its line numbers, and never the note or its name.",
      "Estimated cost: 10 US cents.",
      "of this month's cap is left before this picture.",
      "(you cannot delete it yourself)",
      '1. "Look under rocks", with a picture of "a crab under a rock"; your note says "Crabs hide under rocks." (line 4).',
      'Layout: "one column, top to bottom".',
      ...instructions.map((line) => JSON.stringify(line)),
    ])
      expect(planned.message).toContain(part);
    expect(planned.data).toMatchObject({
      studio: "openai",
      madeBy: "real",
      sends: { caption: keyMessage, size: "1024x1536" },
      instructions,
      answers: { followed: ["shape"], onlyAsked: ["detail", "layout"] },
    });
    expect(requests()).toEqual([]);
    expect(existsSync(pictures)).toBe(false);
  });

  test("what is left of the cap goes down by what a picture cost", async () => {
    const { run, plan, planned, yes } = await capped();
    const leftIn = (message: string) =>
      Number(/ ([0-9.]+) US cents of this month's cap/.exec(message)?.[1]);
    expect((await run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(
      leftIn(planned.message) - leftIn((await plan()).message),
    ).toBeCloseTo(10);
  });

  test("a style, or an Outline whose request is too long, is refused and never cut short", async () => {
    const { plan, write } = openAi();
    expect((await plan("tides.md", "--style", "bold")).causeCode).toBe(
      "DOMAIN_INFOGRAPHIC_REFUSED",
    );
    const long = { words: "x ".repeat(14).trim(), picture: "y".repeat(300) };
    const words = (count: number) => "w".repeat(count);
    const outline = (count: number) => ({
      keyMessage,
      layout: "z".repeat(300),
      takeaways: [
        { ...long, words: words(count) },
        { ...long, words: words(50) },
        { ...long, words: words(50) },
      ],
    });
    write("outline.json", JSON.stringify(outline(1)));
    const short = await plan();
    const sent = textIn(fieldIn(short.data, "sends"), "prompt").length;
    write("outline.json", JSON.stringify(outline(2001 - sent)));
    expect((await plan()).causeCode).toBe("SUCCESS_UNCHANGED");
    write("outline.json", JSON.stringify(outline(2002 - sent)));
    expect(await plan()).toMatchObject({
      causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
      message:
        "The Outline makes a request of 2001 characters, and openai takes at most 2000. Shorten the layout or what to draw for each takeaway.",
    });
  });
});

describe("the request OpenAI gets", () => {
  test("it is exactly the approved words, layout, Settings and instructions, sent once, and the picture is kept", async () => {
    const { run, yes, requests, fakes, stateRoot } = await capped();
    const made = await run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    const [only, ...others] = requests();
    expect(others).toEqual([]);
    expect(only?.url).toBe("https://api.openai.com/v1/images/generations");
    expect(only?.keyMatched).toBe(true);
    expect(JSON.parse(only?.bodyText ?? "")).toEqual(wholeBody);
    expect((await run(yes)).causeCode).toBe("DOMAIN_RUN_USED");
    const kept = await run(await keepYes({ run }));
    expect(kept.causeCode, kept.message).toBe("SUCCESS_COMPLETED");
    expect(fakes.keep.puts).toHaveLength(1);
    expect(requests()).toHaveLength(1);
    expect(JSON.stringify([made, kept])).not.toContain(madeUpKey);
    const saved = readdirSync(join(stateRoot, "pictures/run-test-1"));
    expect(saved).toContain("yes.json");
    for (const name of saved) {
      const text = readFileSync(
        join(stateRoot, "pictures/run-test-1", name),
        "utf8",
      );
      expect(text, name).not.toContain("tides");
      expect(text, name).not.toContain(sha256Of(Buffer.from(noteText)));
    }
  });

  test("a Run folder that vanishes while the picture is drawn leaves the Run in doubt, and one yes sends one request", async () => {
    const { run, yes, requests, vanish } = await capped();
    vanish();
    const made = await run(yes);
    expect(made.causeCode, made.message).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect((await run(yes)).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect(requests()).toHaveLength(1);
  });

  test("the same yes without --studio names the Studio that has the Run, and sends nothing", async () => {
    const { run, yes, requests, vanish } = await capped();
    vanish();
    await run(yes);
    const other = await run(
      yes.filter((word) => word !== "--studio" && word !== "openai"),
    );
    expect(other.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(other.message).toContain(
      "already started with this yes in openai, so nothing was sent to",
    );
    expect(other.message).toContain("add --studio openai");
    expect(other.message).not.toContain("--outline");
    expect(requests()).toHaveLength(1);
  });

  test("another note, note name or line number changes no byte of it, and another word does", async () => {
    const bodies: string[] = [];
    const changes = [
      ["tides.md", noteText, madeUpOutline],
      ["secret-name.md", `${noteText}Private words.\n`, madeUpOutline],
      [
        "tides.md",
        noteText,
        {
          ...madeUpOutline,
          takeaways: madeUpOutline.takeaways.map((item) => ({
            ...item,
            lines: [3],
          })),
        },
      ],
      ["tides.md", noteText, { ...madeUpOutline, layout: "two columns" }],
    ] as const;
    for (const [name, note, outline] of changes) {
      const studio = await capped();
      studio.write(name, note);
      studio.write("outline.json", JSON.stringify(outline));
      const planned = await studio.plan(name);
      const made = await studio.run(stringListIn(planned.data, "yesCommand"));
      expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
      bodies.push(studio.requests()[0]?.bodyText ?? "none");
    }
    const [first, renamed, otherLine, otherLayout] = bodies;
    expect(renamed).toBe(first ?? "");
    expect(otherLine).toBe(first ?? "");
    expect(otherLayout).not.toBe(first ?? "");
  }, 30_000);
});

describe("money", () => {
  test("a picture over the monthly cap is refused before anything is started, and the Plan already says so", async () => {
    const { run, plan, requests, pictures } = openAi();
    const cap = await run(["spending", "cap", "plan", "--usd", "0.09"]);
    await run(stringListIn(cap.data, "yesCommand"));
    const planned = await plan();
    expect(planned.message).toContain(
      "9 US cents of this month's cap is left before this picture.",
    );
    const refused = await run(stringListIn(planned.data, "yesCommand"));
    expect(refused.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
    expect(requests()).toEqual([]);
    expect(existsSync(pictures)).toBe(false);
  });

  test("when the key rule refuses, nothing is counted, and the same yes draws once it is approved", async () => {
    const { run, yes, refuse, allow, requests } = await capped();
    refuse();
    const refused = await run(yes);
    expect(refused.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(refused.message).toContain(
      "openai did not get the request, and nothing was paid: The rule said no. Next: Approve the rule. Try again once that is done.",
    );
    expect((await run(["spending", "show"])).message).toContain(
      "total 0 US cents",
    );
    allow();
    const made = await run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    expect(requests()).toHaveLength(1);
  });

  test("a lost picture stays in doubt, still counts, and is never asked for again", async () => {
    const { run, yes, requests } = await capped({ kind: "drop-before" });
    for (const command of [yes, yes])
      expect((await run(command)).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect((await run(["spending", "show"])).message).toContain(
      "total 10 US cents",
    );
    expect(requests()).toHaveLength(1);
  });

  test("a paid picture that arrived while the command was lost is collected without a second request", async () => {
    const { run, yes, stateRoot, requests } = await capped();
    await run(yes);
    const catalogue = new Catalogue(join(stateRoot, "catalogue"));
    rmSync(join(catalogue.root, "artifacts"), { recursive: true });
    for (const end of ["png", "json"])
      rmSync(join(catalogue.root, `sent/run-test-1.1.picture.${end}`));
    const made = await run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    expect(
      readFileSync(
        join(catalogue.root, "artifacts/art-run-test-1.preview.png"),
      ),
    ).toEqual(Buffer.from(picture));
    expect(requests()).toHaveLength(1);
  });
});

test("the released command uses NotebookLM when no Studio is named, and OpenAI only when it is named and its Setting is there", () => {
  const home = testFolder("infographic-openai-cli-");
  folders.push(home);
  const state = join(home, "state", "agent-content-studio");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "tides.md"), noteText);
  writeFileSync(join(home, "outline.json"), JSON.stringify(madeUpOutline));
  const plan = (...flags: readonly string[]): string =>
    Bun.spawnSync(
      [
        process.execPath,
        resolve(import.meta.dir, "../src/cli.ts"),
        "infographic",
        "make",
        "plan",
        "--source",
        "tides.md",
        "--outline",
        "outline.json",
        ...flags,
        "--json",
      ],
      {
        cwd: home,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: home,
          XDG_STATE_HOME: join(home, "state"),
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_CACHE_HOME: join(home, "cache"),
          XDG_DATA_HOME: join(home, "data"),
        },
        timeout: 20_000,
      },
    ).stdout.toString();
  const settings = join(state, "settings.json");
  expect(plan("--studio", "openai")).toContain(
    "OpenAI cannot draw an infographic until the picture-program Setting",
  );
  writeFileSync(settings, "[]");
  expect(plan("--studio", "openai")).toContain("is not a JSON object");
  writeFileSync(
    settings,
    JSON.stringify({ "picture-program": "/a/system/picture-program" }),
  );
  expect(plan()).toContain("NotebookLM reads the note itself");
  expect(plan("--studio", "openai")).toContain('"studio":"openai"');
}, 30_000);
