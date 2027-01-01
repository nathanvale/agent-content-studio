import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  artifact,
  keyMessage,
  noteStudio,
  noteText,
  outlineStudio,
} from "./support/infographic.ts";
import { setTestSpendingCap } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";

const run = "run-test-1";

async function started(studio: ReturnType<typeof outlineStudio>) {
  await setTestSpendingCap(studio.stateRoot);
  const command = await studio.yes();
  const folder = join(studio.stateRoot, "catalogue");
  return {
    ...studio,
    artifacts: join(folder, "artifacts"),
    preview: join(folder, `artifacts/${artifact}.preview.png`),
    sentFolder: join(folder, "sent"),
    record: join(folder, `sent/${run}.1.json`),
    copy: join(folder, `sent/${run}.1.picture.png`),
    make: () => studio.run(command),
    total: async () =>
      /total ([0-9.]+) US cents/.exec(
        (await studio.run(["spending", "show"])).message,
      )?.[1],
  };
}

const paid = () => started(outlineStudio());

async function inDoubt() {
  const studio = await paid();
  studio.drawing.answer = new Error("made-up lost reply");
  await studio.make();
  studio.drawing.answer = undefined;
  studio.drawing.sent.length = 0;
  return studio;
}

const big = createPictureBytes({
  width: 8200,
  height: 2,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
  seed: 1,
});

describe("a sent record that went missing", () => {
  test("a Run in doubt stays in doubt with its cost held, and is not sent again", async () => {
    const studio = await inDoubt();
    rmSync(studio.record);
    expect((await studio.make()).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect((await studio.make()).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect(studio.drawing.sent).toEqual([]);
    expect(await studio.total()).toBe("7");
  });

  test("a request the Studio still lists gets its record back, so it is not sent again when the listing goes away", async () => {
    const studio = await paid();
    studio.drawing.answer = { kind: "drawing" };
    await studio.make();
    studio.drawing.answer = undefined;
    const before = readFileSync(studio.record);
    rmSync(studio.record);
    expect((await studio.make()).causeCode).toBe("DOMAIN_IMAGE_DRAWING");
    expect(readFileSync(studio.record)).toEqual(before);
    studio.drawing.isLate = true;
    expect((await studio.make()).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("a free Studio is looked at before a second request", async () => {
    const studio = noteStudio();
    const command = await studio.yes();
    studio.drawing.answer = { kind: "drawing" };
    await studio.run(command);
    rmSync(join(studio.stateRoot, "catalogue/sent"), { recursive: true });
    studio.drawing.answer = undefined;
    studio.drawing.finish(run);
    expect((await studio.run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("a copy of the picture is enough to save it, with its cost already settled", async () => {
    const studio = await paid();
    await studio.make();
    studio.drawing.isLate = true;
    rmSync(studio.artifacts, { recursive: true });
    rmSync(studio.record);
    expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(readFileSync(studio.preview)).toEqual(
      Buffer.from(studio.drawing.image),
    );
    expect(studio.drawing.sent).toHaveLength(1);
    expect(await studio.total()).toBe("6.5");
  });

  test("the copy is enough on a free Studio too, even when the Studio no longer lists it", async () => {
    const studio = noteStudio();
    const command = await studio.yes();
    await studio.run(command);
    const folder = join(studio.stateRoot, "catalogue");
    rmSync(join(folder, "artifacts"), { recursive: true });
    rmSync(join(folder, `sent/${run}.1.json`));
    studio.drawing.isLate = true;
    expect((await studio.run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("nothing is sent while the Studio cannot say whether it has the request, and one request goes out once it can", async () => {
    const studio = noteStudio();
    const command = await studio.yes();
    studio.drawing.answer = { kind: "sign-in", repair: "Sign in again." };
    await studio.run(command);
    studio.drawing.answer = undefined;
    studio.drawing.onLook = () => {
      throw new Error("made-up outage");
    };
    const stopped = await studio.run(command);
    expect(stopped.message).toContain(
      "could not say whether it already has this request (made-up outage), so nothing was sent",
    );
    expect(studio.drawing.sent).toEqual([]);
    studio.drawing.onLook = undefined;
    expect((await studio.run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });
});

describe("every picture that arrives is kept", () => {
  test("a picture the Studio lists only once is saved", async () => {
    const studio = await inDoubt();
    studio.drawing.finish(run);
    studio.drawing.onLook = () => {
      studio.drawing.isLate = studio.drawing.looks.length > first;
    };
    const first = studio.drawing.looks.length + 1;
    expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(readFileSync(studio.preview)).toEqual(
      Buffer.from(studio.drawing.image),
    );
  });

  test("a file this tool cannot use is kept and named, and a good one listed later is still saved", async () => {
    const studio = await paid();
    const good = studio.drawing.image;
    studio.drawing.image = big;
    const kept = join(studio.sentFolder, `${run}.1.unusable.png`);
    const refused = await studio.make();
    expect(refused.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(refused.message).toContain(
      "The Studio gave a file this tool cannot use (",
    );
    expect(refused.message).toContain(`That file is kept at ${kept}`);
    expect(refused.message).toContain("It cost 6.5 US cents.");
    expect(readFileSync(kept)).toEqual(Buffer.from(big));
    studio.drawing.isLate = true;
    expect((await studio.make()).message).toContain(kept);
    studio.drawing.isLate = false;
    studio.drawing.image = good;
    studio.drawing.finish(run);
    expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("a file that cannot be used or kept says both", async () => {
    const studio = await paid();
    studio.drawing.image = big;
    studio.drawing.onSend = () => {
      mkdirSync(join(studio.sentFolder, `${run}.1.unusable.png`));
    };
    const refused = await studio.make();
    expect(refused.message).toContain("this tool cannot use (");
    expect(refused.message).toContain("and it could not be kept (");
  });

  test("a copy that cannot be read is named, and is used once it can be", async () => {
    const studio = await paid();
    await studio.make();
    studio.drawing.isLate = true;
    rmSync(studio.artifacts, { recursive: true });
    const second = join(studio.sentFolder, "made-up-link");
    linkSync(studio.copy, second);
    const stopped = await studio.make();
    expect(stopped.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
    expect(stopped.message).toContain(
      "A copy of the picture arrived, and it cannot be used:",
    );
    expect(stopped.message).toContain(`${run}.1.picture.png`);
    rmSync(second);
    expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("when no copy can be saved, the message says the picture arrived", async () => {
    const studio = await paid();
    mkdirSync(studio.artifacts, { recursive: true });
    studio.drawing.onSend = () => {
      chmodSync(studio.sentFolder, 0o500);
      chmodSync(studio.artifacts, 0o500);
    };
    const stopped = await studio.make();
    chmodSync(studio.sentFolder, 0o700);
    chmodSync(studio.artifacts, 0o700);
    expect(stopped.message).toContain(
      "the picture arrived from fake-outline-studio, and neither copy of it could be saved",
    );
    expect(await studio.total()).toBe("6.5");
    expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.drawing.sent).toHaveLength(1);
  });

  test("a damaged Preview is refused with the place of its exact copy, and works once that is put back", async () => {
    const studio = await paid();
    await studio.make();
    writeFileSync(studio.preview, "made-up damage");
    const check = ["infographic", "check", artifact];
    expect((await studio.run(check)).message).toContain(
      `An exact copy is at ${studio.copy}. Copy that file to ${studio.preview}`,
    );
    copyFileSync(studio.copy, studio.preview);
    expect((await studio.run(check)).causeCode).toBe("SUCCESS_UNCHANGED");
    writeFileSync(studio.preview, "made-up damage");
    writeFileSync(studio.copy, "made-up damage");
    expect((await studio.run(check)).message).toContain(
      "make a new one with infographic make plan",
    );
  });
});

test("a finished picture with no known cost keeps its estimate counted", async () => {
  const studio = await paid();
  studio.drawing.usage = null;
  expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
  expect(await studio.total()).toBe("7");
});

test("a note changed after the request went out asks for it back, and never for a new Plan first", async () => {
  const studio = await paid();
  studio.drawing.answer = { kind: "drawing" };
  await studio.make();
  const note = join(studio.home, "tides.md");
  writeFileSync(note, `${noteText}\nOne more line.\n`);
  const changed = await studio.make();
  expect(changed.causeCode).toBe("DOMAIN_YES_MISMATCH");
  expect(changed.message).toContain(
    "Put back what changed, then run the same command.",
  );
  expect(changed.message).not.toContain("infographic make plan");
  expect(changed.repairAction).toStartWith(
    "If this Run already started, put back what changed and run the same command.",
  );
  writeFileSync(note, noteText);
  studio.drawing.finish(run);
  expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
  writeFileSync(note, `${noteText}\nOne more line.\n`);
  const waiting = await studio.make();
  expect(waiting.causeCode).toBe("DOMAIN_RUN_USED");
  expect(waiting.message).toContain(`infographic check ${artifact}`);
  expect(studio.drawing.sent).toHaveLength(1);
  expect(existsSync(studio.preview)).toBe(true);
  expect(readdirSync(studio.sentFolder)).toHaveLength(3);
});

test.each<
  [string, (home: string) => void, string, string, string, readonly string[]]
>([
  [
    "a missing note",
    (home) => rmSync(join(home, "tides.md")),
    "DOMAIN_SOURCE_UNREADABLE",
    "No Source file at tides.md",
    "Pass --source with the path of a readable Markdown file",
    [],
  ],
  [
    "an empty note",
    (home) => writeFileSync(join(home, "tides.md"), " \n"),
    "DOMAIN_OUTLINE_INVALID",
    "the note has 1 lines",
    "Correct what the message names in the Outline file, then run this command again.",
    [],
  ],
  [
    "a broken Outline",
    (home) => writeFileSync(join(home, "outline.json"), "{"),
    "DOMAIN_OUTLINE_INVALID",
    "The Outline is not UTF-8 JSON",
    "Correct what the message names in the Outline file, then run this command again.",
    [],
  ],
  [
    "a Studio refusal",
    () => undefined,
    "DOMAIN_INFOGRAPHIC_REFUSED",
    "takes no --focus",
    "If this Run already started, put back what changed and run the same command.",
    ["--focus", "the rocks"],
  ],
])(
  "after a Run started, %s keeps its real cause and warns against a new Plan when no picture is saved, and shows the picture once saved",
  async (_title, breakInput, causeCode, realCause, repair, extraFlags) => {
    const freshStudio = async () => {
      const studio = outlineStudio();
      await setTestSpendingCap(studio.stateRoot);
      return { ...studio, command: await studio.yes() };
    };
    const open = await freshStudio();
    open.drawing.answer = { kind: "drawing" };
    await open.run(open.command);
    breakInput(open.home);
    const refused = await open.run([...open.command, ...extraFlags]);
    expect(refused.causeCode).toBe(causeCode);
    expect(refused.message).toContain(realCause);
    expect(refused.message).toContain(
      `Run ${run} already started with this yes`,
    );
    expect(refused.message).toContain(
      "put back what was there and run the same command",
    );
    expect(refused.message).toContain(
      "a new Plan sends a new request, which may cost again",
    );
    expect(refused.repairAction).toStartWith(repair);
    expect(open.drawing.sent).toHaveLength(1);

    const saved = await freshStudio();
    expect((await saved.run(saved.command)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );
    breakInput(saved.home);
    const waiting = await saved.run([...saved.command, ...extraFlags]);
    expect(waiting.causeCode).toBe("DOMAIN_RUN_USED");
    expect(waiting.message).toContain(`infographic check ${artifact}`);
    expect(saved.drawing.sent).toHaveLength(1);

    const fresh = await freshStudio();
    breakInput(fresh.home);
    const plain = await fresh.run([...fresh.command, ...extraFlags]);
    expect(plain.causeCode).toBe(causeCode);
    expect(plain.message).toContain(realCause);
    expect(plain.message).not.toContain("already started with this yes");
    expect(fresh.drawing.sent).toEqual([]);
  },
);

test("a lost answer says it cost nothing on a free Studio, and keeps its estimate held on a paid one", async () => {
  const free = noteStudio();
  free.drawing.answer = new Error("The line dropped");
  const freeLost = await free.run(await free.yes());
  expect(freeLost.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
  expect(freeLost.message).toContain("It cost nothing.");
  expect(freeLost.message).not.toContain("It may have cost money.");

  const paidOne = outlineStudio();
  await setTestSpendingCap(paidOne.stateRoot);
  paidOne.drawing.answer = new Error("The line dropped");
  const paidLost = await paidOne.run(await paidOne.yes());
  expect(paidLost.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
  expect(paidLost.message).toContain("It may have cost money.");
  expect((await paidOne.run(["spending", "show"])).message).toContain(
    "total 7 US cents",
  );
});

test("showing an existing picture uses the recorded key message, not the one typed now or the note filename", async () => {
  const studio = noteStudio();
  const command = await studio.yes();
  expect((await studio.run(command)).causeCode).toBe("SUCCESS_COMPLETED");

  const retyped = command.map((item, at) =>
    command[at - 1] === "--key-message" ? "Typed now." : item,
  );
  const withNewMessage = await studio.run(retyped);
  expect(withNewMessage.causeCode).toBe("DOMAIN_RUN_USED");
  expect(withNewMessage.message).toStartWith(
    `Infographic ${JSON.stringify(keyMessage)}. Picture: `,
  );
  expect(withNewMessage.message).not.toContain("Typed now.");

  rmSync(join(studio.home, "tides.md"));
  const withoutNote = await studio.run(command);
  expect(withoutNote.causeCode).toBe("DOMAIN_RUN_USED");
  expect(withoutNote.message).toStartWith(
    `Infographic ${JSON.stringify(keyMessage)}. Picture: `,
  );
  expect(withoutNote.message).not.toContain('Infographic "tides.md".');
});
