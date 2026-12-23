import { join } from "node:path";
import { contractFor } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { commands } from "../commands.ts";
import { artifactMake } from "./artifact-make.ts";
import { artifactMakePlan, artifactPromotePlan } from "./artifact-plan.ts";
import { artifactPromote } from "./artifact-promote.ts";
import { Catalogue } from "../catalogue/catalogue.ts";
import { causes } from "./causes.ts";
import { conceptLook } from "./concept-look.ts";
import { conceptMake } from "./concept-make.ts";
import { conceptMakePlan } from "./concept-plan.ts";
import { doctor } from "./doctor.ts";
import { episodePublishPlan } from "./episode-plan.ts";
import { episodePublish } from "./episode-publish.ts";
import { setup } from "./setup.ts";
import { setupPlan } from "./setup-plan.ts";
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
      artifactMake(state, wiring, catalogue),
      artifactMakePlan(wiring),
      artifactPromote(state, wiring, catalogue),
      artifactPromotePlan(wiring, catalogue),
      conceptMake(state, wiring, catalogue),
      conceptMakePlan(wiring),
      conceptLook(wiring, catalogue),
      episodePublish(state, wiring, catalogue),
      episodePublishPlan(catalogue),
      stateReport(state, catalogue),
      doctor(wiring),
      setup(state, wiring),
      setupPlan(wiring),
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
