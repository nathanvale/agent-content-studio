import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { parsePackReference } from "../pack/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import { privateFolderExample } from "../settings/private-folder.ts";
import { nextPlanFor } from "./pack-next-choice.ts";
import type { NextPlan } from "./pack-next-choice.ts";
import { unfinishedRunsIn, unfinishedRunsText } from "./pack-next-runs.ts";
import { packNextStation } from "./pack-next-stations.ts";
import { packReferencesIn } from "./private-packs.ts";
import { packsPart, refuse } from "./private-parts.ts";
import { unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const planIdentity = "agent-content-studio.pack-next-plan";

export const packArgument = {
  name: "pack",
  summary: "The private Pack, with its version, such as beach-trip@1.",
  required: true,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 128,
    choices: null,
    pattern: null,
  },
} as const;

export function privateFolderFor(wiring: Wiring): Parsed<string> {
  const setting = wiring.privateFolder();
  switch (setting.status) {
    case "set":
      return { ok: true, value: setting.path };
    case "not-set":
      return refuse(
        "No private folder is set, so there is no private Pack",
        `Add ${privateFolderExample} to ${setting.where}, naming an existing folder outside this repository.`,
      );
    case "unusable":
      return refuse(
        `The private-folder Setting in ${setting.where} cannot be used`,
        "Run meme brief --archetype dry-wit to see the exact cause, then correct it.",
      );
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}

export function resolveNextPlan(
  wiring: Wiring,
  rawPack: string,
): Parsed<{ readonly folder: string; readonly plan: NextPlan }> {
  const reference = parsePackReference(rawPack);
  if (reference === undefined)
    return refuse(
      `${JSON.stringify(rawPack)} is not a Pack with its version`,
      "Name it as name@version, such as beach-trip@1.",
    );
  const folder = privateFolderFor(wiring);
  if (!folder.ok) return folder;
  const plan = nextPlanFor(
    folder.value,
    reference,
    packReferencesIn(wiring.packs),
  );
  return plan.ok
    ? { ok: true, value: { folder: folder.value, plan: plan.value } }
    : plan;
}

export function nextVersionsView({ packFiles, archetypeFiles }: NextPlan) {
  return [...packFiles, ...archetypeFiles].map(({ part, from, to }) => ({
    part,
    from: `${from}.json`,
    writes: `${to}.json`,
  }));
}

export function nextVersionsText(plan: NextPlan): string {
  const { from, to, packFiles, archetypeFiles } = plan;
  const made = [...packFiles, ...archetypeFiles].map(
    (file) =>
      `${file.part === packsPart ? "Pack" : "Archetype"} ${file.to} beside ${file.from}`,
  );
  const there =
    packFiles.length > 0
      ? ""
      : `Pack ${to} is already there and stays as it is`;
  if (made.length === 0)
    return `${there}, and no Archetype in use names ${from}`;
  return [...(there === "" ? [] : [there]), ...made].join("; ");
}

function notCheckedText({ notChecked, from }: NextPlan): string {
  return notChecked.length === 0
    ? ""
    : ` These Archetypes could not be read, so check by hand whether they name ${from}: ${notChecked.map((name) => JSON.stringify(name)).join(", ")}.`;
}

export function lookFirstText(plan: NextPlan): string {
  const { from, to, alreadyThere, leftBehind } = plan;
  const locked =
    alreadyThere?.locked === true
      ? ` ${to} is locked, because a final picture used it, so before you edit it make the version after it: pack next plan ${to}.`
      : "";
  const differs =
    alreadyThere?.differs === true
      ? ` ${from} and ${to} are not the same, and this command copies nothing between them: check that ${to} has every edit you made in ${from}.`
      : "";
  const left =
    leftBehind.length === 0
      ? ""
      : ` An earlier run stopped while it wrote these, so they are skipped and stay as they are: ${leftBehind.join(", ")}. If you edited one, copy your edits into the version made here.`;
  return `${locked}${differs}${left}${notCheckedText(plan)}`;
}

export function nextChangeText(
  { to, alreadyThere }: NextPlan,
  otherwise = "",
): string {
  return alreadyThere?.locked === true
    ? ""
    : ` Make your next edits in ${to}${otherwise}.`;
}

export function packNextPlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["pack", "next", "plan"],
    summary:
      "Show the Plan for making the next version of a private Pack: the new files, the private Archetypes that get a new version naming it, and the fingerprint that says yes. Changes nothing.",
    input: { ...emptyInput, arguments: [packArgument] },
    capabilities: {},
    stations: [
      unchangedStation(planIdentity, "The next version was planned."),
      packNextStation(planIdentity),
    ],
    run: async (input, context) => {
      const resolved = resolveNextPlan(wiring, input.pack);
      if (!resolved.ok)
        return context.result(
          {
            commandIdentity: planIdentity,
            causeCode: "DOMAIN_PACK_UNREADABLE",
          },
          {
            message: `${resolved.cause}. ${resolved.repair}`,
            data: null,
            effects: unchangedEffects,
          },
        );
      const { plan } = resolved.value;
      const newFiles = nextVersionsView(plan);
      const unfinishedRuns = await unfinishedRunsIn(catalogue);
      const message =
        newFiles.length === 0
          ? `${nextVersionsText(plan)}.${lookFirstText(plan)} Nothing was changed.${nextChangeText(plan, ", or name it to plan the version after it")} Only if an earlier pack next stopped before it finished, run the yesCommand once to close it; it writes nothing.`
          : `Plan: ${nextVersionsText(plan)}. Your files stay where they are, unchanged. The newest version of an Archetype is the one that is used, so the older ones are no longer in use.${lookFirstText(plan)}${unfinishedRunsText(unfinishedRuns)} Run the yesCommand to do it; nothing was changed.`;
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message,
          data: {
            pack: plan.from,
            next: plan.to,
            newFiles,
            notChecked: plan.notChecked,
            leftBehind: plan.leftBehind,
            nextDiffers: plan.alreadyThere?.differs ?? false,
            unfinishedRuns,
            fingerprint: plan.fingerprint,
            yesCommand: ["pack", "next", plan.from, "--yes", plan.fingerprint],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
