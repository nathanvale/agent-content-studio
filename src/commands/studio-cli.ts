import { join } from "node:path";
import { contractFor } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { commands } from "../commands.ts";
import { archetypeList } from "./archetype-list.ts";
import { artifactMake } from "./artifact-make.ts";
import { artifactMakePlan, artifactPromotePlan } from "./artifact-plan.ts";
import { artifactPromote } from "./artifact-promote.ts";
import { Catalogue } from "../catalogue/catalogue.ts";
import { causes } from "./causes.ts";
import { infographicCheck } from "./infographic-check.ts";
import { infographicMake } from "./infographic-make.ts";
import { infographicMakePlan } from "./infographic-plan.ts";
import { memeBrief } from "./meme-brief.ts";
import { memeLook } from "./meme-look.ts";
import { memeMake } from "./meme-make.ts";
import { memeMakePlan } from "./meme-plan.ts";
import { memeReaction } from "./meme-reaction.ts";
import { memeReactionPlan } from "./meme-reaction-plan.ts";
import { memeRemove } from "./meme-remove.ts";
import { memeRemovePlan } from "./meme-remove-plan.ts";
import { doctor } from "./doctor.ts";
import { packNext } from "./pack-next.ts";
import { packNextPlan } from "./pack-next-plan.ts";
import { episodePublishPlan } from "./episode-plan.ts";
import { episodePublish } from "./episode-publish.ts";
import { keepCheck } from "./keep-check.ts";
import { keepRecord } from "./keep-record.ts";
import { setup } from "./setup.ts";
import { setupPlan } from "./setup-plan.ts";
import { spendingCap, spendingCapPlan } from "./spending-cap.ts";
import { spendingReset, spendingResetPlan } from "./spending-reset.ts";
import { spendingMonth } from "./spending-month.ts";
import { reportIdentity } from "./stations.ts";
import { stateReport } from "./state-report.ts";
import type { Wiring } from "./wiring.ts";

export function studioCli(wiring: Wiring) {
  const state = stateAddon({
    root: join(wiring.stateRoot, "journal"),
    report: reportIdentity,
  });
  const catalogue = new Catalogue(join(wiring.stateRoot, "catalogue"));
  const contract = contractFor({
    cli: "agent-content-studio",
    commands: [
      ...commands,
      archetypeList(wiring),
      artifactMake(state, wiring, catalogue),
      artifactMakePlan(wiring),
      artifactPromote(state, wiring, catalogue),
      artifactPromotePlan(wiring, catalogue),
      infographicCheck(catalogue),
      infographicMake(state, wiring, catalogue),
      infographicMakePlan(wiring, catalogue),
      memeBrief(wiring, catalogue),
      memeMake(state, wiring, catalogue),
      memeMakePlan(wiring, catalogue),
      memeLook(wiring, catalogue),
      memeReaction(state, wiring, catalogue),
      memeReactionPlan(wiring, catalogue),
      memeRemove(state, wiring, catalogue),
      memeRemovePlan(wiring, catalogue),
      packNext(state, wiring),
      packNextPlan(wiring, catalogue),
      episodePublish(state, wiring, catalogue),
      episodePublishPlan(catalogue),
      keepCheck(wiring, catalogue),
      keepRecord(state, wiring, catalogue),
      stateReport(state, catalogue),
      doctor(wiring),
      setup(state, wiring),
      setupPlan(wiring),
      spendingMonth(wiring, catalogue),
      spendingCapPlan(wiring, catalogue),
      spendingCap(state, wiring, catalogue),
      spendingResetPlan(wiring, catalogue),
      spendingReset(state, wiring, catalogue),
    ],
    causes,
    state: state.descriptor,
    installedAddons: ["state", "programs"],
  });
  return {
    contract,
    setup: {
      addons: { programs: programsAddon() },
      emergencyRecord: state.emergencyRecord,
    },
  };
}
