import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import {
  sleepsAndSays,
  startedPipe,
  startedProgram,
} from "./support/program-ready.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const calls = () => ({ nlm: ["login --check"], gog: [] });

test("a program that started before anyone looked is still seen, because its one message waits in the pipe", async () => {
  const folder = testFolder("program-ready-");
  const pipe = startedPipe(folder);
  const program = Bun.spawn([
    "/bin/sh",
    "-c",
    sleepsAndSays(pipe, join(folder, "child.pid"), 60),
  ]);
  const settled = Bun.spawn([
    "/bin/sh",
    "-c",
    `until [ -s "${join(folder, "child.pid")}" ]; do :; done`,
  ]);
  await settled.exited;
  const pid = await startedProgram(folder, {
    ended: new Promise(() => undefined),
    calls,
  });
  expect(pid).toBeGreaterThan(0);
  process.kill(pid, "SIGKILL");
  await program.exited;
});

test("a start that never comes names what every made-up program was called with", async () => {
  const folder = testFolder("program-ready-");
  startedPipe(folder);
  const waited = startedProgram(folder, {
    ended: new Promise(() => undefined),
    calls,
    limitMilliseconds: 100,
  });
  expect(await waited.catch(String)).toContain(
    'did not happen within the bounded wait\'s limit of 100 ms. Calls so far: {"nlm":["login --check"],"gog":[]}',
  );
});

test("a run that ends first says so, with the calls", async () => {
  const folder = testFolder("program-ready-");
  startedPipe(folder);
  const waited = startedProgram(folder, {
    ended: Promise.resolve({ exitCode: 3 }),
    calls,
  });
  expect(await waited.catch(String)).toContain(
    'The run ended first: {"exitCode":3} Calls so far: {"nlm":["login --check"]',
  );
});
