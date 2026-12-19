import type { Ports } from "../shared/ports.ts";

type Clock = {
  now(): number;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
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
};
