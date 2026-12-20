import { expect } from "bun:test";
import { runChecks } from "../../src/doctor/rules.ts";
import { driveKeepChecks } from "../../src/drive/keep-checks.ts";
import {
  HandMadeGog,
  keepAccount,
  keepFolder,
} from "./fakes/keep-checks-gog.ts";
import { skeleton } from "./skeleton.ts";

export const now = Date.parse("2026-12-20T09:00:00Z");

export type Script = ConstructorParameters<typeof HandMadeGog>[0];
type Tools = Parameters<typeof driveKeepChecks>[0];

export const endsInSetup: unknown = expect.stringMatching(
  / agent-content-studio setup$/,
);
export const endsInClientFile: unknown = expect.stringMatching(
  / agent-content-studio setup --google-client <the client file>$/,
);
export const anyText: unknown = expect.any(String);
export const containing = (text: string): unknown =>
  expect.stringContaining(text);
const endsInDoctor: unknown = expect.stringMatching(
  / agent-content-studio doctor$/,
);

export function checksOver(gog: HandMadeGog, tools: Partial<Tools> = {}) {
  return driveKeepChecks({
    account: { ok: true, value: keepAccount },
    folder: { ok: true, value: keepFolder },
    gog: gog.gog,
    now: () => now,
    timeoutMilliseconds: 10_000,
    ...tools,
  });
}

export async function reportOf(script: Script, tools: Partial<Tools> = {}) {
  const gog = new HandMadeGog(script, {
    timeoutMilliseconds: tools.timeoutMilliseconds ?? 10_000,
  });
  const report = await runChecks(
    checksOver(gog, tools),
    new AbortController().signal,
  );
  return { gog, report };
}

export async function exitOf(script: Script) {
  const result = await skeleton({
    checks: () => checksOver(new HandMadeGog(script)),
  }).run(["doctor", "--verbose"]);
  return { exitCode: result.exitCode, message: result.message };
}

export const waitRepair = { applicability: "wait", action: endsInDoctor };
