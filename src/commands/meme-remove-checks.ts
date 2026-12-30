import type { ProgramsCapability, RecordedEffect } from "agent-cli-kernel";
import type { ImageStudioPort, KeepPort } from "../shared/ports.ts";
import type { RemoveEffect } from "./meme-remove-step.ts";
import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type { ActiveTryPlan } from "./meme-remove-runs.ts";
import { runMatchesStudio } from "./meme-state.ts";
import { adapterFor, keepFor, stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

type StudioWords = {
  readonly otherStudio: string;
  readonly drawing: string;
};

const removeWords: StudioWords = {
  otherStudio:
    "so its private folder cannot be cleared and nothing was removed",
  drawing:
    "so nothing was removed. Wait for it to finish, then run the same meme remove command again.",
};

function otherStudioRefusal(
  records: readonly ActiveRunRecord[],
  studio: ImageStudioPort,
  words: StudioWords,
): CauseRefused<"DOMAIN_RUN_USED"> | null {
  const record = records.find((entry) => !runMatchesStudio(entry, studio));
  if (record === undefined) return null;
  const { run } = record;
  return {
    ok: false,
    causeCode: "DOMAIN_RUN_USED",
    message:
      record.imageStudio.kind === "hand-in"
        ? `Run ${run.text} is for a handed-in picture, not the wired image Studio, ${words.otherStudio}.`
        : `Run ${run.text} is for image Studio ${record.imageStudio.studio}, not the wired Adapter, ${words.otherStudio}.`,
  };
}

export async function checkDrawRefusal(
  tries: readonly Pick<ActiveRunRecord, "run">[],
  studio: ImageStudioPort,
  words = removeWords,
): Promise<CauseRefused<"DOMAIN_CHANGE_HELD" | "DOMAIN_STEP_FAILED"> | null> {
  if (studio.capabilities.kind !== "draw") return null;
  for (const { run } of tries) {
    const looked = await stepResult(() => studio.look(run));
    if (!looked.ok) return looked;
    if (looked.value.kind === "drawing")
      return {
        ok: false,
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `Run ${run.text} is currently being drawn, ${words.drawing}`,
      };
  }
  return null;
}

export async function studioForRuns(
  adapter: Wiring["ports"]["imageStudio"],
  records: readonly ActiveRunRecord[],
  words = removeWords,
): Promise<
  | { readonly ok: true; readonly port: ImageStudioPort }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_CHANGE_HELD"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_STEP_FAILED"
    >
> {
  const studio = adapterFor(adapter, "image Studio");
  if (!studio.ok) return studio;
  const { port } = studio;
  if (records.length === 0) return studio;
  const other = otherStudioRefusal(records, port, words);
  if (other !== null) return other;
  const looked = await stepResult(() => port.busy());
  if (!looked.ok) return looked;
  if (looked.value.busy)
    return {
      ok: false,
      causeCode: "DOMAIN_CHANGE_HELD",
      message: `${looked.value.cause}, ${words.drawing}`,
    };
  return (await checkDrawRefusal(records, port, words)) ?? { ok: true, port };
}

export async function keepForRemove(
  adapter: Wiring["ports"]["keep"],
  programs: Pick<ProgramsCapability, "inspect" | "domain">,
  effect: { current: RecordedEffect<RemoveEffect> | undefined },
  tries: readonly ActiveTryPlan[],
): Promise<
  | { readonly ok: true; readonly port: KeepPort | null }
  | Exclude<Awaited<ReturnType<typeof keepFor>>, { readonly ok: true }>
> {
  const checked = new Set<string | undefined>();
  let port: KeepPort | null = null;
  for (const { driveCopy } of tries) {
    if (driveCopy === null || driveCopy.sharedWith !== null) continue;
    if (checked.has(driveCopy.keepFolder)) continue;
    checked.add(driveCopy.keepFolder);
    const { keepFolder: folder, contentHash } = driveCopy;
    const target = { folder, contentHash };
    const ready = await keepFor(adapter, programs, effect, target, true);
    if (!ready.ok) return ready;
    port = ready.port;
  }
  return { ok: true, port };
}
