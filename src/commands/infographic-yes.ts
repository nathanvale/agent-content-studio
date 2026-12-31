import type { RunKey } from "../artifact/rules.ts";
import type { InfographicSettings } from "../infographic/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { InfographicPlanned } from "./infographic-request.ts";

export function infographicPlanTextFor(
  run: RunKey,
  studio: string,
  settings: InfographicSettings,
  planned: InfographicPlanned,
): string {
  const { studioPlan, focus, keyMessage, source, outlineSha256 } = planned;
  const { shape, detail, style } = settings;
  return JSON.stringify({
    run: run.text,
    studio,
    usCents: studioPlan.usCents,
    settings: { shape, detail, style, focus },
    keyMessage,
    source: { name: source.name, sha256: source.sha256 },
    outlineSha256,
    ...(studioPlan.sends === undefined ? {} : { sends: studioPlan.sends }),
  });
}

export function infographicYesFor(
  ...shown: Parameters<typeof infographicPlanTextFor>
): string {
  return sha256Of(new TextEncoder().encode(infographicPlanTextFor(...shown)));
}
