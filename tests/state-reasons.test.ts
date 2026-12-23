import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Harness = ReturnType<typeof skeleton>;

const locked = new Set<string>();

function lockJournal(studio: Harness): void {
  const operations = join(studio.stateRoot, "journal", "operations");
  for (const operation of readdirSync(operations)) {
    const events = join(operations, operation, "events");
    chmodSync(events, 0o400);
    locked.add(events);
  }
}

afterEach(() => {
  for (const events of locked) chmodSync(events, 0o700);
  locked.clear();
});

const roomRepair =
  "Check that your user can write in its state folder and that the disk has room.";
const notWritten =
  "This command could not write its record of the change (EACCES: ";

function withoutPath(message: string): string {
  return message.replace(/EACCES: [^']*'[^']*'/g, "EACCES: ");
}

const commands = [
  [
    "make",
    (studio: Harness) => [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-new",
    ],
  ],
  ["promote", () => ["artifact", "promote", "art-run-old"]],
] as const;

describe.each(commands)(
  "%s says when it could not write its own record",
  (_which, argvOf) => {
    test("while its Job is still running", async () => {
      const studio = skeleton();
      await makePreview(studio, "run-old");
      studio.fakes.studio.onTick = () => {
        lockJournal(studio);
        studio.fakes.studio.holdJobs();
      };
      const pending = await studio.run([...argvOf(studio), "--timeout", "1"]);
      expect(pending).toMatchObject({ causeCode: "DOMAIN_JOB_PENDING" });
      expect(withoutPath(pending.message)).toContain(
        `: ${notWritten}). ${roomRepair} Studio Job fake-job-2 is still `,
      );
    });

    test("after a step failed for another reason", async () => {
      const studio = skeleton();
      await makePreview(studio, "run-old");
      studio.fakes.studio.createJob = () => {
        lockJournal(studio);
        return Promise.reject(new Error("The made-up Studio said no."));
      };
      const unconfirmed = await studio.run(argvOf(studio));
      expect(unconfirmed).toMatchObject({
        causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      });
      expect(withoutPath(unconfirmed.message)).toContain(
        ` is not confirmed: The made-up Studio said no. ${notWritten}). ${roomRepair} A Studio Job may already exist`,
      );
    });

    test("once, when that is the step that failed", async () => {
      const studio = skeleton();
      await makePreview(studio, "run-old");
      studio.fakes.studio.onTick = () => {
        lockJournal(studio);
      };
      const partial = await studio.run(argvOf(studio));
      expect(partial).toMatchObject({ causeCode: "DOMAIN_CHANGE_PARTIAL" });
      expect(partial.message.split("EACCES").length).toBe(2);
      expect(partial.message).toContain(roomRepair);
    });
  },
);

describe("publish says when it could not write its own record", () => {
  async function finalStudio() {
    let onPublish = () => {};
    const studio = skeleton({
      publishScript: {
        onPublish: () => {
          onPublish();
        },
      },
    });
    const key = await makePreview(studio, "run-old");
    await studio.run(["artifact", "promote", key]);
    return {
      studio,
      argv: ["episode", "publish", key, "--feed", "test"],
      lockOnPublish: () => {
        onPublish = () => {
          lockJournal(studio);
        };
      },
    };
  }

  test("after the origin took the Episode", async () => {
    const { studio, argv, lockOnPublish } = await finalStudio();
    lockOnPublish();
    const unconfirmed = await studio.run(argv);
    expect(unconfirmed).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    expect(withoutPath(unconfirmed.message)).toContain(
      `is not confirmed: a step did not confirm. ${notWritten}). ${roomRepair} Run episode publish`,
    );
  });

  test("before the origin was asked", async () => {
    const { studio, argv } = await finalStudio();
    const { credentials } = studio.fakes;
    const lease = credentials.lease.bind(credentials);
    let leases = 0;
    credentials.lease = (name) => {
      leases += 1;
      if (leases === 2) lockJournal(studio);
      return lease(name);
    };
    const partial = await studio.run(argv);
    expect(partial).toMatchObject({ causeCode: "DOMAIN_CHANGE_PARTIAL" });
    expect(withoutPath(partial.message)).toContain(
      `because it can hold a Credential. ${notWritten}). ${roomRepair} Run the same command again`,
    );
    expect(studio.fakes.publish.published.length).toBe(0);
  });
});
