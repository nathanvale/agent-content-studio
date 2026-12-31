import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Catalogue } from "../../src/catalogue/catalogue.ts";
import {
  FakeNoteInfographicStudio,
  FakeOutlineInfographicStudio,
} from "./fakes/infographic-studio.ts";
import type { StudioMark } from "../../src/keep/rules.ts";
import { skeleton } from "./skeleton.ts";

export const keyMessage = "Low tide is the best time to look for crabs.";
export const noteText =
  "# Tides\n\nLow tide shows the rock pools.\nCrabs hide under rocks.\n";

export const madeUpOutline = {
  keyMessage,
  takeaways: [
    {
      words: "Look under rocks",
      picture: "a crab under a rock",
      lines: [4],
    },
    { words: "Go at low tide", picture: "a beach with rock pools" },
  ],
  layout: "one column, top to bottom",
};

const plan = ["infographic", "make", "plan", "--source", "tides.md"];

type Ran = Awaited<ReturnType<ReturnType<typeof skeleton>["run"]>>;

async function yesCommandFrom(planned: Promise<Ran>): Promise<string[]> {
  const { data } = await planned;
  const given: unknown = Reflect.get(Object(data), "yesCommand");
  if (!Array.isArray(given)) throw new Error("The Plan gave no yesCommand.");
  return given.map(String);
}

type StudioOptions = Pick<
  Parameters<typeof skeleton>[0] & object,
  "stateFolder" | "keepPort" | "initialNow"
> & { readonly madeBy?: StudioMark };

export function noteStudio({ madeBy, ...options }: StudioOptions = {}) {
  const studio = new FakeNoteInfographicStudio(madeBy);
  const cli = skeleton({ ...options, infographicStudio: studio });
  writeFileSync(join(cli.home, "tides.md"), noteText);
  return {
    ...cli,
    asked: studio.asked,
    drawing: studio.drawing,
    catalogue: new Catalogue(join(cli.stateRoot, "catalogue")),
    yes: (...flags: readonly string[]) =>
      yesCommandFrom(cli.run([...plan, "--key-message", keyMessage, ...flags])),
    plan: (...flags: readonly string[]) => cli.run([...plan, ...flags]),
  };
}

export function outlineStudio(
  outline: unknown = madeUpOutline,
  { madeBy, ...options }: StudioOptions = {},
) {
  const studio = new FakeOutlineInfographicStudio(madeBy);
  const cli = skeleton({ ...options, infographicStudio: studio });
  writeFileSync(join(cli.home, "tides.md"), noteText);
  writeFileSync(join(cli.home, "outline.json"), JSON.stringify(outline));
  return {
    ...cli,
    asked: studio.asked,
    drawing: studio.drawing,
    catalogue: new Catalogue(join(cli.stateRoot, "catalogue")),
    yes: (...flags: readonly string[]) =>
      yesCommandFrom(cli.run([...plan, "--outline", "outline.json", ...flags])),
    plan: (...flags: readonly string[]) =>
      cli.run([...plan, "--outline", "outline.json", ...flags]),
    planBare: (...flags: readonly string[]) => cli.run([...plan, ...flags]),
  };
}

export const artifact = "art-run-test-1";
export const description = "A crab sits under a rock beside a low tide mark.";

type Runner = Pick<ReturnType<typeof skeleton>, "run">;

export function promotePlan({ run }: Runner, words: string = description) {
  return run(["artifact", "promote", "plan", artifact, "--description", words]);
}

export function keepYes(cli: Runner, words: string = description) {
  return yesCommandFrom(promotePlan(cli, words));
}
