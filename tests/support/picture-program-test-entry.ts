import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runPictureProgramEntry } from "../../src/image-studio/picture-program.ts";

export const pictureProgramTestEntryPath = import.meta.path;

type ProgramCall = Parameters<typeof runPictureProgramEntry>[0];
import { fieldOf } from "../../src/pack/rules.ts";
import {
  waitForPath,
  type FakeNetworkPlan,
  type FakeNetworkStep,
  type RecordedRequest,
} from "./picture-program-plan.ts";

function optionalString(raw: unknown, key: string): string | undefined {
  const value = fieldOf(raw, key);
  return typeof value === "string" ? value : undefined;
}

function parseStep(raw: unknown): FakeNetworkStep {
  const kind = fieldOf(raw, "kind");
  const holdUntilFile = optionalString(raw, "holdUntilFile");
  const reachedFile = optionalString(raw, "reachedFile");
  if (kind === "drop-before")
    return { kind: "drop-before", holdUntilFile, reachedFile };
  if (kind === "drop-during")
    return {
      kind: "drop-during",
      status: Number(fieldOf(raw, "status") ?? 200),
      partialBody: optionalString(raw, "partialBody") ?? "",
      holdUntilFile,
      reachedFile,
    };
  if (kind === "hang") return { kind: "hang", reachedFile };
  if (kind === "oversized")
    return {
      kind: "oversized",
      status: Number(fieldOf(raw, "status") ?? 200),
      bytes: Number(fieldOf(raw, "bytes") ?? 0),
    };
  return {
    kind: "response",
    status: Number(fieldOf(raw, "status") ?? 500),
    requestId: optionalString(raw, "requestId"),
    bodyText: optionalString(raw, "bodyText") ?? "{}",
    holdUntilFile,
    reachedFile,
  };
}

function loadPlan(planFolder: string): FakeNetworkPlan {
  const raw: unknown = JSON.parse(
    readFileSync(join(planFolder, "plan.json"), "utf8"),
  );
  const expectedKey = optionalString(raw, "expectedKey") ?? "";
  const rawSteps = fieldOf(raw, "steps");
  const steps = Array.isArray(rawSteps) ? rawSteps.map(parseStep) : [];
  return {
    expectedKey,
    steps,
    beforeSentReachedFile: optionalString(raw, "beforeSentReachedFile"),
    beforeSentHoldUntilFile: optionalString(raw, "beforeSentHoldUntilFile"),
    programPidFile: optionalString(raw, "programPidFile"),
  };
}

function currentRunInWorkingFolder(): string | undefined {
  for (const name of ["drawing.json", "next.json"]) {
    const filePath = join(process.cwd(), name);
    if (!existsSync(filePath)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      const run = fieldOf(parsed, "run");
      if (typeof run === "string") return run;
    } catch {
      continue;
    }
  }
  return undefined;
}

function sentExistsInWorkingFolder(): boolean {
  const run = currentRunInWorkingFolder();
  return run !== undefined && existsSync(join(process.cwd(), run, "sent"));
}

function makeTestNow(planFolder: string): () => number {
  let heldOnce = false;
  return () => {
    const plan = loadPlan(planFolder);
    if (!heldOnce && plan.beforeSentReachedFile !== undefined) {
      heldOnce = true;
      if (plan.programPidFile !== undefined)
        writeFileSync(plan.programPidFile, `${String(process.pid)}\n`);
      writeFileSync(plan.beforeSentReachedFile, `${String(process.pid)}\n`);
      if (plan.beforeSentHoldUntilFile !== undefined) {
        const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
        const deadline = Date.now() + 10_000;
        while (
          !existsSync(plan.beforeSentHoldUntilFile) &&
          Date.now() < deadline
        )
          Atomics.wait(waitBuffer, 0, 0, 10);
      }
    }
    return Date.now();
  };
}

function makeDropDuringResponse(status: number, partialBody: string): Response {
  const encoded = new TextEncoder().encode(partialBody);
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(encoded);
        return;
      }
      controller.error(new Error("connection dropped mid-body"));
    },
  });
  return new Response(stream, { status });
}

function makeOversizedResponse(status: number, totalBytes: number): Response {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunk.byteLength, totalBytes - sent);
      sent += size;
      controller.enqueue(chunk.subarray(0, size));
    },
  });
  return new Response(stream, { status });
}

function headerValue(
  headers: RequestInit["headers"],
  name: string,
): string | null {
  return headers === undefined ? null : new Headers(headers).get(name);
}

function nextStepIndex(planFolder: string): number {
  const logPath = join(planFolder, "requests.jsonl");
  if (!existsSync(logPath)) return 0;
  const lines = readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line !== "");
  return lines.length;
}

function makeFakeCall(planFolder: string): ProgramCall {
  return async (url, init) => {
    const plan = loadPlan(planFolder);
    const index = nextStepIndex(planFolder);
    const step: FakeNetworkStep = plan.steps[index] ??
      plan.steps[plan.steps.length - 1] ?? {
        kind: "response",
        status: 500,
        bodyText: "{}",
      };
    const auth = headerValue(init.headers, "authorization");
    const headers = Object.fromEntries(
      [...new Headers(init.headers)].map(([name, value]) => [
        name,
        value.replaceAll(plan.expectedKey, "<key>"),
      ]),
    );
    const bodyText = typeof init.body === "string" ? init.body : "";
    const run = currentRunInWorkingFolder();
    const record: RecordedRequest = {
      url,
      method: init.method ?? "GET",
      redirect: init.redirect,
      headers,
      keyMatched: auth === `Bearer ${plan.expectedKey}`,
      bodyText,
      sentExistsAtCall: sentExistsInWorkingFolder(),
      envKeys: Object.keys(process.env).toSorted(),
      cwd: process.cwd(),
      ...(run === undefined ? {} : { run }),
      pid: process.pid,
    };
    appendFileSync(
      join(planFolder, "requests.jsonl"),
      `${JSON.stringify(record)}\n`,
    );
    if (plan.programPidFile !== undefined)
      writeFileSync(plan.programPidFile, `${String(process.pid)}\n`);
    if ("reachedFile" in step && step.reachedFile !== undefined)
      writeFileSync(step.reachedFile, `${String(process.pid)}\n`);
    if ("holdUntilFile" in step && step.holdUntilFile !== undefined)
      await waitForPath(step.holdUntilFile, init.signal);
    switch (step.kind) {
      case "response": {
        const headers = new Headers({ "content-type": "application/json" });
        if (step.requestId !== undefined)
          headers.set("x-request-id", step.requestId);
        return new Response(step.bodyText, { status: step.status, headers });
      }
      case "drop-before":
        throw new Error("connection lost before response");
      case "drop-during":
        return makeDropDuringResponse(step.status, step.partialBody);
      case "hang":
        return await new Promise<Response>((_, reject) => {
          const onAbort = () => reject(new Error("aborted"));
          if (init.signal?.aborted) {
            onAbort();
            return;
          }
          init.signal?.addEventListener("abort", onAbort, { once: true });
        });
      case "oversized":
        return makeOversizedResponse(step.status, step.bytes);
      default: {
        const unhandled: never = step;
        return unhandled;
      }
    }
  };
}

if (import.meta.main) {
  const planFolder = process.argv[2];
  if (planFolder === undefined) process.exitCode = 3;
  else
    process.exitCode = await runPictureProgramEntry(
      makeFakeCall(planFolder),
      undefined,
      undefined,
      makeTestNow(planFolder),
    );
}
