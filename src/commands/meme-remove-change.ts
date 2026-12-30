import type { stateAddon } from "agent-cli-kernel/addons/state";
import type { RunKey } from "../artifact/rules.ts";
import { loadedState } from "../shared/loaded-state.ts";

type State = Pick<ReturnType<typeof stateAddon>, "report" | "history">;

function giveUpCommand(commandIdentity: string, artifact: string): string {
  switch (commandIdentity) {
    case "agent-content-studio.meme-make":
      return `meme make --run ${artifact.slice("art-".length)} --give-up`;
    case "agent-content-studio.artifact-promote":
      return `artifact promote ${artifact} --give-up`;
    default:
      return "";
  }
}

export async function endChangeRepair(
  state: State,
  outcome: { readonly kind: string; readonly operationId?: string },
  target: RunKey,
  onlyThisTry: boolean,
): Promise<string> {
  if (outcome.kind !== "unresolved-case") return "";
  const report = state.report();
  const entry = report.ok
    ? report.unfinished.find((item) => item.operationId === outcome.operationId)
    : undefined;
  if (entry === undefined) return "";
  const history = loadedState(await state.history(entry.operationId));
  const artifact: unknown = Reflect.get(Object(history.facts), "artifact");
  const earlier = entry.commandIdentity
    .replace("agent-content-studio.", "")
    .replaceAll("-", " ");
  const giveUp =
    typeof artifact === "string"
      ? giveUpCommand(entry.commandIdentity, artifact)
      : "";
  const where = typeof artifact === "string" ? artifact : target.text;
  const plan = `meme remove plan ${target.text}${onlyThisTry ? " --only-this-try" : ""}`;
  const finish = ` It is an earlier ${earlier} for ${where}. To finish it, run that same ${earlier} command again.`;
  return giveUp === ""
    ? `${finish} Then run ${plan} for a fresh yes.`
    : `${finish} To give up on it, run ${giveUp}, then run ${plan}.`;
}
