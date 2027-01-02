import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedProgramFind } from "../src/commands/program-find.ts";
import { studioProgramCheckFor } from "../src/commands/studio-program-check.ts";
import { setupChecks, runChecks } from "../src/doctor/rules.ts";
import { localChecks } from "../src/doctor/local.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import {
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import { foundAt } from "./support/program-ready.ts";
import { testFolder } from "./support/test-folder.ts";

const folders: string[] = [];
const cli = join(import.meta.dir, "../src/cli.ts");

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

describe("pinnedProgramFind asks mise first and falls back to PATH only when mise is absent or has none", () => {
  test("returns mise path when mise has the tool, without falling back to PATH", async () => {
    const root = testFolder("acs-wiring-pinned-");
    folders.push(root);
    const found = await pinnedProgramFind(
      root,
      "/a/bin/mise",
      "sh",
    )(() =>
      Promise.resolve({
        kind: "ran",
        stdout: "/a/mise/shims/sh\n",
        stderr: "",
        exitCode: 0,
        terminationConfirmed: true,
        outputTruncated: false,
      }),
    );
    expect(found).toEqual({ kind: "found", path: "/a/mise/shims/sh" });
  });

  test("falls back to PATH when mise is null or says it has none", async () => {
    const root = testFolder("acs-wiring-pinned-");
    folders.push(root);
    const shPath = Bun.which("sh") ?? "";
    expect(
      await pinnedProgramFind(
        root,
        null,
        "sh",
      )(() => Promise.reject(new Error("mise should not run"))),
    ).toEqual({ kind: "found", path: shPath });

    expect(
      await pinnedProgramFind(
        root,
        "/a/bin/mise",
        "sh",
      )(() =>
        Promise.resolve({
          kind: "ran",
          stdout: "",
          stderr: "mise ERROR sh is not a mise bin\n",
          exitCode: 1,
          terminationConfirmed: true,
          outputTruncated: false,
        }),
      ),
    ).toEqual({ kind: "found", path: shPath });

    expect(
      await pinnedProgramFind(
        root,
        null,
        "made-up-missing-tool",
      )(() => Promise.reject(new Error("mise should not run"))),
    ).toEqual({ kind: "not-found" });
  });

  test("returns could-not-tell without falling back to PATH and never claims tool is not on PATH", async () => {
    const root = testFolder("acs-wiring-pinned-");
    folders.push(root);
    const found = await pinnedProgramFind(
      root,
      "/a/bin/mise",
      "sh",
    )(() =>
      Promise.resolve({
        kind: "ran",
        stdout: "",
        stderr: "mise ERROR broken config\n",
        exitCode: 1,
        terminationConfirmed: true,
        outputTruncated: false,
      }),
    );
    expect(found.kind).toBe("could-not-tell");
    if (found.kind !== "could-not-tell") return;
    expect(found.cause).toContain("broken config");
    expect(found.cause).not.toContain("not on PATH");
  });
});

describe("doctor check studio.program.pinned", () => {
  test("waits for the tools.pinned check", () => {
    const checks = setupChecks([
      ...localChecks(new FakeCheckout()),
      ...studioProgramCheckFor(foundAt("/a/mise/nlm"))(
        () => Promise.reject(new Error("must not run")),
        new Map(),
      ),
    ]);
    expect(
      checks.find(({ id }) => id === "studio.program.pinned")?.requires,
    ).toEqual(["tools.pinned"]);
  });

  test("passes on pinned version, fails on wrong version (bounded, accounts removed) or missing, unknown on bad exit or could-not-tell", async () => {
    const runWith = (
      found: Parameters<typeof studioProgramCheckFor>[0],
      inspect: Parameters<ReturnType<typeof studioProgramCheckFor>>[0],
    ) => {
      const checks = setupChecks([
        ...localChecks(new FakeCheckout()),
        ...studioProgramCheckFor(found)(inspect, new Map()),
      ]);
      return runChecks(checks, new AbortController().signal);
    };

    const passReport = await runWith(foundAt("/a/mise/nlm"), () =>
      Promise.resolve({
        kind: "ran",
        stdout: "nlm version 0.20.3\n",
        stderr: "",
        exitCode: 0,
        terminationConfirmed: true,
        outputTruncated: false,
      }),
    );
    expect(
      passReport.checks.find((c) => c.id === "studio.program.pinned"),
    ).toEqual({
      id: "studio.program.pinned",
      port: "studio",
      status: "pass",
      cause: "nlm 0.20.3 runs, from /a/mise/nlm.",
      repair: null,
    });

    const wrongReport = await runWith(foundAt("/a/old/nlm"), () =>
      Promise.resolve({
        kind: "ran",
        stdout: `nlm version 0.19.0 for person@example.com ${"x".repeat(300)}\n`,
        stderr: "",
        exitCode: 0,
        terminationConfirmed: true,
        outputTruncated: false,
      }),
    );
    const wrong = wrongReport.checks.find(
      (c) => c.id === "studio.program.pinned",
    );
    expect(wrong?.status).toBe("fail");
    expect(wrong?.cause).toContain("/a/old/nlm");
    expect(wrong?.cause).toContain("0.19.0");
    expect(wrong?.cause).toContain("0.20.3");
    expect(wrong?.cause).not.toContain("person@example.com");
    expect(wrong?.cause.length).toBeLessThan(300);
    expect(wrong?.repair?.action).toContain("mise install");

    const missingReport = await runWith(foundAt(null), () =>
      Promise.reject(new Error("must not run")),
    );
    const missing = missingReport.checks.find(
      (c) => c.id === "studio.program.pinned",
    );
    expect(missing?.status).toBe("fail");
    expect(missing?.repair?.action).toContain("mise install");

    const untoldReport = await runWith(
      () => Promise.resolve({ kind: "could-not-tell", cause: "mise broke" }),
      () => Promise.reject(new Error("must not run")),
    );
    const untold = untoldReport.checks.find(
      (c) => c.id === "studio.program.pinned",
    );
    expect(untold?.status).toBe("unknown");
    expect(untold?.cause).toBe("mise broke.");
    expect(untold?.cause).toContain("mise broke");

    const badExitReport = await runWith(foundAt("/a/mise/nlm"), () =>
      Promise.resolve({
        kind: "ran",
        stdout: "",
        stderr: "crash",
        exitCode: 2,
        terminationConfirmed: true,
        outputTruncated: false,
      }),
    );
    const badExit = badExitReport.checks.find(
      (c) => c.id === "studio.program.pinned",
    );
    expect(badExit?.status).toBe("unknown");
  });

  test("through src/cli.ts, a made-up mise nlm wins over an older made-up PATH nlm", async () => {
    const root = testFolder("acs-wiring-cli-nlm-");
    folders.push(root);
    const state = join(root, "state");
    mkdirSync(join(state, "agent-content-studio"), { recursive: true });
    writeFileSync(
      join(state, "agent-content-studio", "settings.json"),
      JSON.stringify({ "studio-account": studioAccount }),
    );
    const pathBin = join(root, "path-bin");
    const miseBin = join(root, "mise-bin");
    mkdirSync(pathBin, { recursive: true });
    mkdirSync(miseBin, { recursive: true });

    const signInOut = join(root, "sign-in.txt");
    writeFileSync(signInOut, studioSignInOutput("signed-in").stdout);

    const pathNlm = join(pathBin, "nlm");
    writeFileSync(pathNlm, '#!/bin/sh\necho "nlm version 0.19.0"\n', {
      mode: 0o755,
    });

    const miseNlm = join(miseBin, "nlm");
    writeFileSync(
      miseNlm,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "nlm version 0.20.3"; exit 0; fi',
        `cat "${signInOut}"`,
      ].join("\n"),
      { mode: 0o755 },
    );

    const mise = join(pathBin, "mise");
    writeFileSync(
      mise,
      [
        "#!/bin/sh",
        'if [ "$1" = "which" ] && [ "$2" = "nlm" ]; then',
        `  echo "${miseNlm}"`,
        "  exit 0",
        "fi",
        'if [ "$1" = "which" ]; then',
        '  echo "mise ERROR $2 is not a mise bin" >&2',
        "  exit 1",
        "fi",
        "echo '{}'",
      ].join("\n"),
      { mode: 0o755 },
    );
    chmodSync(mise, 0o755);

    const child = Bun.spawn([process.execPath, cli, "doctor", "--json"], {
      cwd: root,
      env: {
        PATH: `${pathBin}:/usr/bin:/bin`,
        HOME: root,
        XDG_STATE_HOME: state,
        NO_COLOR: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const parsed: unknown = JSON.parse(stdout);
    const checks = fieldOf(
      fieldOf(fieldOf(parsed, "result"), "data"),
      "checks",
    );
    const rows: readonly unknown[] = Array.isArray(checks) ? checks : [];
    const pinnedRow = rows.find(
      (entry) => fieldOf(entry, "id") === "studio.program.pinned",
    );
    expect(pinnedRow, stderr).toMatchObject({
      id: "studio.program.pinned",
      port: "studio",
      status: "pass",
      cause: `nlm 0.20.3 runs, from ${miseNlm}.`,
    });
  });
});
