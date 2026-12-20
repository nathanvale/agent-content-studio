import type { Check, ProgramRun, Question } from "../doctor/rules.ts";
import type { Ports } from "../shared/ports.ts";

type Clock = {
  now(): number;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
};

type Prompt = {
  readonly terminal: boolean;
  ask(question: Question): Promise<string | undefined>;
};

type Mint = {
  runKey(): string;
  episodeGuid(): string;
};

export type Wiring = {
  readonly stateRoot: string;
  readonly workingFolder: string;
  readonly ports: Ports;
  readonly clock: Clock;
  readonly mint: Mint;
  readonly packs: readonly unknown[];
  readonly pollMilliseconds: number;
  readonly checks: (inspect: ProgramRun) => readonly Check[];
  readonly questions: readonly Question[];
  readonly prompt: Prompt | null;
};
