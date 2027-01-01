import { expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTestSpendingCap } from "./support/meme.ts";
import {
  artifact,
  keyMessage,
  madeUpOutline,
  noteStudio,
  noteText,
  outlineStudio,
} from "./support/infographic.ts";

const opening = `Infographic ${JSON.stringify(keyMessage)}.`;
const check = ["infographic", "check", artifact];
const report = ["state", "report"];

async function waitingNote() {
  const studio = noteStudio();
  await studio.run(await studio.yes());
  return {
    ...studio,
    picture: join(
      studio.stateRoot,
      `catalogue/artifacts/${artifact}.preview.png`,
    ),
  };
}

test("the Check brief gives the picture and the note as it was sent, even after the note changed", async () => {
  const { run, home, picture, stateRoot } = await waitingNote();
  writeFileSync(join(home, "tides.md"), "# Something else\n");
  const checked = await run(check);
  expect(checked).toMatchObject({
    causeCode: "SUCCESS_UNCHANGED",
    data: {
      artifact,
      keyMessage,
      picture,
      compareWith: { kind: "note", name: "tides.md", text: noteText },
    },
  });
  expect(checked.message).toBe(
    `${opening} Picture: ${picture}. Give this Check brief to an agent that did not write the Outline. What it finds is a warning, never a refusal. Next: read what it finds. This version cannot approve an infographic yet.`,
  );
  expect(checked.message).not.toContain(stateRoot.concat("/runs"));
});

test("the Check brief asks for every kind of mistake, worst first, and for the written description", async () => {
  const { run } = await waitingNote();
  expect(await run(check)).toMatchObject({
    data: {
      instructions: [
        "Give this to an agent that did not write the Outline or ask for the picture.",
        "Look at the picture, then compare it with compareWith and with nothing else.",
        "List contradictions first: anything the picture says that compareWith says differently.",
        "Then list garbled words, then anything in the picture that is not found in compareWith, then a missing main point.",
        "Be strict on numbers, names and dates: each one must match exactly.",
        "Show the three worst, and the rest only when asked.",
        "Say what was checked and what was not. Never say the picture is correct.",
        "Then write the written description: what the picture shows, in a few sentences on one line.",
      ],
    },
  });
});

test("a picture drawn from an Outline is compared with the Outline and not the note", async () => {
  const { yes, run, stateRoot } = outlineStudio();
  await setTestSpendingCap(stateRoot);
  await run(await yes());
  const checked = await run(check);
  expect(checked).toMatchObject({
    data: {
      compareWith: {
        kind: "outline",
        outline: { keyMessage, layout: madeUpOutline.layout },
      },
    },
  });
  expect(JSON.stringify(checked.data)).not.toContain("tides.md");
});

test("state report lists a waiting infographic by its key message, with its picture and next step, and never as overdue", async () => {
  const { run, picture } = await waitingNote();
  const reported = await run(report);
  expect(reported.message).toBe(
    `0 unfinished changes, 1 Artifacts, 0 Episodes. ${opening} Picture: ${picture}. Its Preview ${artifact} is waiting for you. Next: check it with infographic check ${artifact}. There is nothing to try again.`,
  );
  expect(reported.message).not.toMatch(/overdue|late/i);
});

test("state report says when each was made only when two share a key message", async () => {
  const { yes, run } = noteStudio({ initialNow: 90_000 });
  await run(await yes());
  expect((await run(report)).message).not.toContain("It was made at");
  await run(await yes());
  expect(
    (await run(report)).message.match(/It was made at 1970-01-01 00:01 UTC\./g),
  ).toHaveLength(2);
});

test("state report says when the note changed, went away or cannot be read, and blocks nothing", async () => {
  const { run, home, stateRoot } = await waitingNote();
  const noteOf = async () => {
    const { causeCode, message } = await run(report);
    return { causeCode, said: message.split("try again.")[1] };
  };
  const sent = " The picture shows the note as it was sent.";
  writeFileSync(join(home, "tides.md"), "changed");
  expect(await noteOf()).toEqual({
    causeCode: "SUCCESS_UNCHANGED",
    said: ` Your note "tides.md" changed after this was made.${sent}`,
  });
  rmSync(join(home, "tides.md"));
  expect(await noteOf()).toEqual({
    causeCode: "SUCCESS_UNCHANGED",
    said: ` Your note "tides.md" was moved or deleted after this was made.${sent}`,
  });
  rmSync(join(stateRoot, "catalogue/runs/run-test-1.json"));
  expect(await noteOf()).toEqual({
    causeCode: "SUCCESS_UNCHANGED",
    said: ` Your note "tides.md" cannot be read now, so nothing says whether it changed.${sent}`,
  });
});

test("a changed picture, a changed saved note, other work and an unknown key get no Check brief", async () => {
  const changedPicture = await waitingNote();
  writeFileSync(changedPicture.picture, "made-up other bytes");
  const pictureRefused = await changedPicture.run(check);
  const changedNote = await waitingNote();
  writeFileSync(
    join(changedNote.stateRoot, `catalogue/artifacts/${artifact}.source.md`),
    "other",
  );
  const noteRefused = await changedNote.run(check);
  const other = noteStudio();
  await other.run(["artifact", "make", "--source", other.note]);
  expect([
    pictureRefused.causeCode,
    noteRefused.causeCode,
    (await other.run(check)).causeCode,
    (await other.run(["infographic", "check", "art-none"])).causeCode,
  ]).toEqual([
    "DOMAIN_STATE_UNREADABLE",
    "DOMAIN_STATE_UNREADABLE",
    "DOMAIN_INFOGRAPHIC_REFUSED",
    "DOMAIN_ARTIFACT_UNKNOWN",
  ]);
  expect(pictureRefused.message).toContain("The picture of");
  expect(noteRefused.message).toContain("The note of");
});

test("approving an infographic is refused in this version, and leaves the picture as it was", async () => {
  const studio = await waitingNote();
  const before = readFileSync(studio.picture);
  for (const command of [
    ["artifact", "promote", artifact],
    ["artifact", "promote", "plan", artifact],
    ["artifact", "promote", artifact, "--yes", "0".repeat(64)],
  ]) {
    const refused = await studio.run(command);
    expect(refused.causeCode).toBe("DOMAIN_ARTIFACT_NOT_PREVIEW");
    expect(refused.message).toContain("cannot approve one yet");
  }
  expect(readFileSync(studio.picture)).toEqual(before);
  expect(await studio.run(["state", "report"])).toMatchObject({
    data: { artifacts: [{ artifact, stage: "preview" }] },
  });
});
