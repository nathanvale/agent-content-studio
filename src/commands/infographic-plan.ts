import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { outlineWithNoteWords } from "../infographic/rules.ts";
import type {
  InfographicSettings,
  InfographicSettingName,
} from "../infographic/rules.ts";
import type { InfographicStudioPort } from "../shared/ports.ts";
import { centsToCost } from "../spending/cost.ts";
import { formatCostCents } from "../spending/rules.ts";
import { drawProblemField, drawProblemNotice } from "./draw-problem.ts";
import { spendingPlanSummary } from "./draw-spending.ts";
import {
  infographicAskedFrom,
  infographicPlanConstraints,
  infographicPlanFlags,
  infographicStudioFor,
} from "./infographic-flags.ts";
import { planInfographic } from "./infographic-request.ts";
import type {
  InfographicAsked,
  InfographicPlanned,
} from "./infographic-request.ts";
import {
  infographicRequestStations,
  infographicStudioStation,
} from "./infographic-stations.ts";
import { infographicYesFor } from "./infographic-yes.ts";
import { sourceStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.infographic-make-plan";

type SettingAnswers = {
  readonly followed: readonly InfographicSettingName[];
  readonly onlyAsked: readonly InfographicSettingName[];
};

type PrivateDetails = {
  readonly looked: boolean;
  readonly found: readonly string[];
};

function privateDetailsText({ looked, found }: PrivateDetails): string {
  if (!looked)
    return "Nobody has looked for names or contact details in what would be sent.";
  const answer =
    found.length === 0
      ? "Your agent looked for names and contact details and found none."
      : `Names or contact details your agent found: ${found.map((item) => JSON.stringify(item)).join(", ")}.`;
  return `${answer} It can miss some.`;
}

function copiesText(
  studio: string,
  copies: InfographicPlanned["studioPlan"]["copies"],
): string {
  return copies.length === 0
    ? `No copy stays with ${studio}.`
    : `Copies that stay with ${studio}: ${copies.map(({ what, deleteAt }) => `${what} (${deleteAt === null ? "you cannot delete it yourself" : `delete it at ${deleteAt}`})`).join("; ")}.`;
}

function settingsText(
  settings: InfographicSettings,
  focus: string | null,
): string {
  const style =
    settings.style === null ? "no style picked" : `style ${settings.style}`;
  const dwell = focus === null ? "no focus" : `focus ${JSON.stringify(focus)}`;
  return `${settings.shape}, ${settings.detail} detail, ${style}, ${dwell}`;
}

function planMessage(
  port: InfographicStudioPort,
  planned: InfographicPlanned,
  settings: InfographicSettings,
  privateDetails: PrivateDetails,
  answers: SettingAnswers,
  spending: string,
): string {
  const { studioPlan } = planned;
  const pretend =
    port.madeBy === "fake"
      ? " It is a pretend Studio and draws no real picture."
      : "";
  const cost =
    studioPlan.usCents === null
      ? "It costs no money."
      : `Estimated cost: ${String(studioPlan.usCents)} US cents.`;
  const followed =
    answers.followed.length === 0
      ? ""
      : ` ${port.studio} always follows: ${answers.followed.join(", ")}.`;
  const asks =
    answers.onlyAsked.length === 0
      ? ""
      : ` Only requests, which it may not follow: ${answers.onlyAsked.join(", ")}.`;
  return `Key message: ${JSON.stringify(planned.keyMessage)} Plan: ${port.studio} gets ${studioPlan.gets}.${pretend} ${privateDetailsText(privateDetails)} ${cost}${spending} ${copiesText(port.studio, studioPlan.copies)}${followed}${asks}${outlineText(planned)} Source: ${planned.source.name}. Settings: ${settingsText(settings, planned.focus)}. Nothing was sent, and nothing is until you say yes with infographic make.`;
}

function outlineText({
  outline,
  source,
  studioPlan,
}: InfographicPlanned): string {
  if (outline === null) return "";
  const takeaways = outlineWithNoteWords(outline, source.text).map(
    ({ words, picture, noteWords }, at) => {
      const from =
        noteWords.length === 0
          ? "no line of the note is named for it"
          : `your note says ${noteWords.map(({ line, text }) => `${JSON.stringify(text)} (line ${String(line)})`).join(" and ")}`;
      return `${String(at + 1)}. ${JSON.stringify(words)}, with a picture of ${JSON.stringify(picture)}; ${from}.`;
    },
  );
  const { instructions = [] } = studioPlan;
  const fixed =
    instructions.length === 0
      ? ""
      : ` Fixed drawing instructions, word for word: ${instructions.map((line) => JSON.stringify(line)).join(" ")}`;
  return ` Takeaways: ${takeaways.join(" ")} The words of your note are shown here only and are not sent. Layout: ${JSON.stringify(outline.layout)}.${fixed}`;
}

async function planSpending(
  wiring: Wiring,
  catalogue: Catalogue,
  port: InfographicStudioPort,
  run: RunKey,
  usCents: number | null,
) {
  const { data, notice } = await spendingPlanSummary({
    wiring,
    catalogue,
    draw: {
      run,
      cost: usCents === null ? null : centsToCost(usCents),
      look: () => Promise.resolve({ kind: "not-sent" }),
      studios: [{ name: port.studio, look: (asked) => port.look(asked) }],
    },
  });
  const left =
    data !== null && "capUsCents" in data && data.capUsCents !== null
      ? Math.max(0, data.capUsCents - data.totalUsCents)
      : null;
  const leftText =
    left === null
      ? ""
      : ` ${formatCostCents(centsToCost(left))} of this month's cap is left before this picture.`;
  return { data, text: `${leftText}${notice}` };
}

function yesCommandFor(
  { sourcePath, keyMessage, outlinePath, focus, settings }: InfographicAsked,
  studio: string | undefined,
  run: RunKey,
  yes: string,
): readonly string[] {
  const flags = {
    "--studio": studio,
    "--source": sourcePath,
    "--outline": outlinePath,
    "--key-message": keyMessage,
    "--focus": focus,
    "--shape": settings.shape,
    "--detail": settings.detail,
    "--style": settings.style ?? undefined,
    "--run": run.text,
    "--yes": yes,
  };
  return [
    "infographic",
    "make",
    ...Object.entries(flags).flatMap(([name, value]) =>
      value === undefined ? [] : [name, value],
    ),
  ];
}

export function infographicMakePlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["infographic", "make", "plan"],
    summary:
      "Show the Plan for one infographic of one note: its key message, which Studio gets what, the names your agent found, the cost, the copies that stay with the Studio, and the Settings. Sends and changes nothing.",
    input: {
      ...emptyInput,
      options: infographicPlanFlags,
      constraints: infographicPlanConstraints,
    },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Plan was made."),
      infographicStudioStation(identity),
      sourceStation(identity),
      ...infographicRequestStations(identity),
    ],
    run: async (input, context) => {
      const adapter = infographicStudioFor(wiring.ports, input["--studio"]);
      if (!adapter.ok)
        return context.result(
          { commandIdentity: identity, causeCode: adapter.causeCode },
          { message: adapter.message, data: null, effects: unchangedEffects },
        );
      const { port } = adapter;
      const asked = infographicAskedFrom(input);
      const { settings } = asked;
      const planned = planInfographic(port, asked, wiring.workingFolder);
      if (!planned.ok)
        return context.result(
          { commandIdentity: identity, causeCode: planned.causeCode },
          { message: planned.message, data: null, effects: unchangedEffects },
        );
      const { studioPlan, source } = planned;
      const minted = RunKey.parse(wiring.mint.runKey());
      if (!minted.ok) throw new Error(minted.cause);
      const run = minted.value;
      const yes = infographicYesFor(run, port.studio, settings, planned);
      const found = input["--private-detail"] ?? [];
      const privateDetails: PrivateDetails = {
        looked: found.length > 0 || input["--no-private-details"] === true,
        found,
      };
      const spending = await planSpending(
        wiring,
        catalogue,
        port,
        run,
        studioPlan.usCents,
      );
      const answers: SettingAnswers = {
        followed: planned.given.filter((name) =>
          studioPlan.followed.includes(name),
        ),
        onlyAsked: planned.given.filter(
          (name) => !studioPlan.followed.includes(name),
        ),
      };
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `${planMessage(
            port,
            planned,
            settings,
            privateDetails,
            answers,
            spending.text,
          )}${drawProblemNotice(port.drawProblem)}`,
          data: {
            run: run.text,
            fingerprint: yes,
            yesCommand: yesCommandFor(asked, input["--studio"], run, yes),
            keyMessage: planned.keyMessage,
            studio: port.studio,
            madeBy: port.madeBy,
            gets: studioPlan.gets,
            privateDetails,
            cost:
              studioPlan.usCents === null
                ? null
                : { usCents: studioPlan.usCents },
            copies: studioPlan.copies,
            answers,
            source: { name: source.name, sha256: source.sha256 },
            settings: { ...settings, focus: planned.focus },
            outline: planned.outline,
            ...(planned.outline === null
              ? {}
              : {
                  takeaways: outlineWithNoteWords(planned.outline, source.text),
                }),
            ...(studioPlan.sends === undefined
              ? {}
              : {
                  sends: studioPlan.sends,
                  instructions: studioPlan.instructions ?? [],
                }),
            ...(spending.data === null ? {} : { spending: spending.data }),
            ...drawProblemField(port.drawProblem),
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
