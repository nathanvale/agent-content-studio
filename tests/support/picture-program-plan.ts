import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fieldOf } from "../../src/pack/rules.ts";

export const minimalSystemPath = `${sep}usr${sep}bin:${sep}bin`;

export type FakeNetworkStep =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly requestId?: string | undefined;
      readonly bodyText: string;
      readonly holdUntilFile?: string | undefined;
      readonly reachedFile?: string | undefined;
    }
  | {
      readonly kind: "drop-before";
      readonly holdUntilFile?: string | undefined;
      readonly reachedFile?: string | undefined;
    }
  | {
      readonly kind: "drop-during";
      readonly status: number;
      readonly partialBody: string;
      readonly holdUntilFile?: string | undefined;
      readonly reachedFile?: string | undefined;
    }
  | {
      readonly kind: "hang";
      readonly reachedFile?: string | undefined;
    }
  | {
      readonly kind: "oversized";
      readonly status: number;
      readonly bytes: number;
    };

export type FakeNetworkPlan = {
  readonly expectedKey: string;
  readonly steps: readonly FakeNetworkStep[];
  readonly beforeSentReachedFile?: string | undefined;
  readonly beforeSentHoldUntilFile?: string | undefined;
  readonly programPidFile?: string | undefined;
};

export type RecordedRequest = {
  readonly url: string;
  readonly method: string;
  readonly redirect: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly keyMatched: boolean;
  readonly bodyText: string;
  readonly sentExistsAtCall: boolean;
  readonly envKeys: readonly string[];
  readonly cwd: string;
  readonly run?: string | undefined;
  readonly pid?: number | undefined;
};

const pathCheckMilliseconds = 10;

export function waitForPath(
  filePath: string,
  signal?: AbortSignal | null,
): Promise<void> {
  if (existsSync(filePath)) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      clearInterval(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      finish();
      reject(new Error("aborted"));
    };
    const timer = setInterval(() => {
      if (!existsSync(filePath)) return;
      finish();
      resolve();
    }, pathCheckMilliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function stringField(raw: unknown, key: string): string {
  const value = fieldOf(raw, key);
  return typeof value === "string" ? value : "";
}

function parseRecordedRequest(raw: unknown): RecordedRequest {
  const redirect = fieldOf(raw, "redirect");
  const headers: Record<string, string> = {};
  const rawHeaders: unknown = fieldOf(raw, "headers");
  if (typeof rawHeaders === "object" && rawHeaders !== null)
    for (const name of Object.keys(rawHeaders))
      headers[name] = stringField(rawHeaders, name);
  const rawEnv = fieldOf(raw, "envKeys");
  const envKeys: string[] = [];
  if (Array.isArray(rawEnv))
    for (const entry of rawEnv)
      if (typeof entry === "string") envKeys.push(entry);
  const rawRun = fieldOf(raw, "run");
  const rawPid = fieldOf(raw, "pid");
  return {
    url: stringField(raw, "url"),
    method: stringField(raw, "method"),
    redirect: typeof redirect === "string" ? redirect : undefined,
    headers,
    keyMatched: fieldOf(raw, "keyMatched") === true,
    bodyText: stringField(raw, "bodyText"),
    sentExistsAtCall: fieldOf(raw, "sentExistsAtCall") === true,
    envKeys,
    cwd: stringField(raw, "cwd"),
    ...(typeof rawRun === "string" ? { run: rawRun } : {}),
    ...(typeof rawPid === "number" ? { pid: rawPid } : {}),
  };
}

export function writeNetworkPlan(
  planFolder: string,
  plan: FakeNetworkPlan,
): void {
  mkdirSync(planFolder, { recursive: true });
  writeFileSync(
    join(planFolder, "plan.json"),
    `${JSON.stringify(plan, null, 2)}\n`,
  );
}

export function readRecordedRequests(planFolder: string): RecordedRequest[] {
  const logPath = join(planFolder, "requests.jsonl");
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, "utf8").trim();
  if (text === "") return [];
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => parseRecordedRequest(JSON.parse(line)));
}
