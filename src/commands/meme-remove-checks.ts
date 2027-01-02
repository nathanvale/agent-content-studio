import type { ProgramsCapability, RecordedEffect } from "agent-cli-kernel";
import type { KeepPort, Ports, RecordedImageStudio } from "../shared/ports.ts";
import type { RemoveEffect } from "./meme-remove-step.ts";
import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type { ActiveTryPlan } from "./meme-remove-runs.ts";
import {
  imageStudioAdapterOf,
  keepImageStudioAdapter,
  studioForRecord,
} from "./meme-studio.ts";
import { keepFor, stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

export type RunStudios = ReadonlyMap<string, RecordedImageStudio>;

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

export async function checkDrawRefusal(
  tries: readonly Pick<ActiveRunRecord, "run">[],
  studios: RunStudios,
  words = removeWords,
): Promise<CauseRefused<"DOMAIN_CHANGE_HELD" | "DOMAIN_STEP_FAILED"> | null> {
  for (const { run } of tries) {
    const studio = studios.get(run.text);
    if (studio === undefined || studio.capabilities.kind !== "draw") continue;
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
  ports: Pick<Ports, "imageStudio" | "recordedImageStudios">,
  records: readonly ActiveRunRecord[],
  words = removeWords,
  readStudio: () => ReturnType<
    typeof imageStudioAdapterOf
  > = keepImageStudioAdapter(ports.imageStudio),
): Promise<
  | { readonly ok: true; readonly studios: RunStudios }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_CHANGE_HELD"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_STEP_FAILED"
    >
> {
  const studios = new Map<string, RecordedImageStudio>();
  if (records.length === 0) return { ok: true, studios };
  const wired = readStudio();
  const distinct = new Set<RecordedImageStudio>();
  for (const record of records) {
    const resolved = studioForRecord(
      wired,
      ports.recordedImageStudios,
      record,
      words.otherStudio,
    );
    if (!resolved.ok) return resolved;
    studios.set(record.run.text, resolved.studio);
    distinct.add(resolved.studio);
  }
  for (const studio of distinct) {
    const looked = await stepResult(() => studio.busy());
    if (!looked.ok) return looked;
    if (looked.value.busy)
      return {
        ok: false,
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `${looked.value.cause}, ${words.drawing}`,
      };
  }
  return (
    (await checkDrawRefusal(records, studios, words)) ?? {
      ok: true,
      studios,
    }
  );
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
