import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { setupCommand } from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import {
  fixesFor,
  fixesMissing,
  fixesMissingText,
  flagOf,
  repairsOf,
  settingsFor,
  valueParsed,
  waitsOnFixes,
} from "../setup/rules.ts";
import { lookFor, settingsLayerOf } from "./setup.ts";
import { stateUnreadableStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.setup-plan";

function runsText(
  fixes: readonly { readonly id: string; readonly program: string }[],
  flags: readonly string[],
): string {
  const listed = fixes.map((each) => `${each.id}: ${each.program}`).join(", ");
  if (flags.length === 0)
    return fixes.length === 0
      ? "Plan: Setup would run no fix."
      : `Plan: Setup would run ${listed}.`;
  const needs = `Plan: Setup needs ${String(flags.length)} value${flags.length === 1 ? "" : "s"} first: ${flags.join(", ")}.`;
  return fixes.length === 0
    ? needs
    : `${needs} Only after they are given would it run ${listed}.`;
}

function planText(
  fixes: readonly { readonly id: string; readonly program: string }[],
  flags: readonly string[],
  person: readonly unknown[],
  notYet: readonly { readonly id: string }[],
): string {
  const runs = runsText(fixes, flags);
  const stops =
    person.length === 0
      ? runs
      : `${runs} Then it would stop for ${String(person.length)} person repair${person.length === 1 ? "" : "s"}.`;
  return `${stops}${fixesMissingText(notYet)}`;
}

export function setupPlan(
  wiring: Pick<Wiring, "checks" | "questions" | "stateRoot">,
) {
  return command({
    identity,
    route: ["setup", "plan"],
    summary: `Show the Plan for ${setupCommand}: the fixes it would run, the Setup checks it would look at again, the person repairs it would stop for and the values it would ask for. Runs no fix and changes nothing.`,
    input: emptyInput,
    capabilities: { programs: true },
    stations: [
      unchangedStation(identity, "The Plan was resolved."),
      stateUnreadableStation(identity),
    ],
    run: async (_input, context) => {
      const { checks, report } = await lookFor(
        wiring,
        context.programs,
        context.signal,
      )();
      const due = fixesFor(report, checks, new Set());
      const fixes = due.map(({ id, fix }) => ({ id, program: fix.program }));
      const person = repairsOf(report, "person");
      const notYet = fixesMissing(report, checks);
      const asked = settingsFor(report, checks);
      const layer =
        asked.size === 0 ? undefined : settingsLayerOf(wiring.stateRoot);
      if (layer?.kind === "unreadable")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_STATE_UNREADABLE" },
          { message: layer.cause, data: null, effects: unchangedEffects },
        );
      const stored = layer?.value;
      const questions = wiring.questions
        .filter(
          (question) =>
            asked.has(question.setting) &&
            !valueParsed(question, fieldOf(stored, question.setting)),
        )
        .map((question) => ({
          setting: question.setting,
          question: question.text,
          allowed: question.allowed,
          flag: flagOf(question.setting),
        }));
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: planText(
            fixes,
            questions.map(({ flag }) => flag),
            person,
            notYet,
          ),
          data: {
            fixes,
            again: waitsOnFixes(report, checks, due),
            person,
            notYet,
            questions,
            status: report.status,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
