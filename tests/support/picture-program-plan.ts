import {
  existsSync,
  mkdirSync,
  readFileSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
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
};

export type RecordedRequest = {
  readonly url: string;
  readonly method: string;
  readonly redirect: string | undefined;
  readonly contentType: string | null;
  readonly keyMatched: boolean;
  readonly bodyText: string;
  readonly sentExistsAtCall: boolean;
  readonly envKeys: readonly string[];
  readonly cwd: string;
};

export function waitForPath(
  filePath: string,
  signal?: AbortSignal | null,
): Promise<void> {
  if (existsSync(filePath)) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<void>((resolve, reject) => {
    const folder = dirname(filePath);
    const watcher = watch(folder, () => {
      if (!existsSync(filePath)) return;
      cleanup();
      resolve();
    });
    const onAbort = () => {
      cleanup();
      reject(new Error("aborted"));
    };
    const cleanup = () => {
      watcher.close();
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (existsSync(filePath)) {
      cleanup();
      resolve();
    }
  });
}

function stringField(raw: unknown, key: string): string {
  const value = fieldOf(raw, key);
  return typeof value === "string" ? value : "";
}

function parseRecordedRequest(raw: unknown): RecordedRequest {
  const redirect = fieldOf(raw, "redirect");
  const contentType = fieldOf(raw, "contentType");
  const rawEnv = fieldOf(raw, "envKeys");
  const envKeys: string[] = [];
  if (Array.isArray(rawEnv))
    for (const entry of rawEnv)
      if (typeof entry === "string") envKeys.push(entry);
  return {
    url: stringField(raw, "url"),
    method: stringField(raw, "method"),
    redirect: typeof redirect === "string" ? redirect : undefined,
    contentType: typeof contentType === "string" ? contentType : null,
    keyMatched: fieldOf(raw, "keyMatched") === true,
    bodyText: stringField(raw, "bodyText"),
    sentExistsAtCall: fieldOf(raw, "sentExistsAtCall") === true,
    envKeys,
    cwd: stringField(raw, "cwd"),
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
