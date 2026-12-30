import type {
  Check,
  BytesQuestion,
  FlagBytes,
  ProgramRun,
  Question,
} from "../doctor/rules.ts";
import type { PrivateFolderSetting } from "../settings/private-folder.ts";
import type { Ports } from "../shared/ports.ts";

type Clock = {
  now(): number;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  readonly timeZone: string;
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
  readonly privateFolder: () => PrivateFolderSetting;
  readonly workingFolder: string;
  readonly ports: Ports;
  readonly clock: Clock;
  readonly mint: Mint;
  readonly packs: readonly unknown[];
  readonly archetypes: readonly unknown[];
  readonly packsFolder: string;
  readonly pollMilliseconds: number;
  readonly checks: (inspect: ProgramRun, files?: FlagBytes) => readonly Check[];
  readonly questions: readonly Question[];
  readonly files: readonly BytesQuestion[];
  readonly prompt: Prompt | null;
};
