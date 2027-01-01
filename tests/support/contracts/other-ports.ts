import { describe, expect, test } from "bun:test";
import { EpisodeGuid, FeedName } from "../../../src/episode/rules.ts";
import {
  keepCheckEntriesOf,
  keepCopyFor,
  md5Of,
} from "../../../src/keep/rules.ts";
import type {
  CredentialsPort,
  KeepPort,
  PublishPort,
  SignInPort,
} from "../../../src/shared/ports.ts";

function parsed<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly cause: string },
): T {
  if (!result.ok) throw new Error(result.cause);
  return result.value;
}

export function signInContract(adapter: string, make: () => SignInPort): void {
  describe(`Sign-in Port contract: ${adapter}`, () => {
    test("check answers signed-in, expired or signed-out, naming no secret", async () => {
      const state = await make().check();
      expect(["signed-in", "expired", "signed-out"]).toContain(state.kind);
      expect(JSON.stringify(state)).not.toMatch(/token|cookie|password/i);
    });
  });
}

export function credentialsContract(
  adapter: string,
  make: () => CredentialsPort,
  known: {
    readonly credential: string;
    readonly secret: string;
    readonly program?: string;
    readonly ruleLimitMilliseconds?: number;
  },
): void {
  describe(`Credentials Port contract: ${adapter}`, () => {
    test("a known Credential is granted without exposing its secret, and an unknown one is missing", async () => {
      const port = make();
      const lease = await port.lease(known.credential);
      expect(lease.kind).toBe("granted");
      expect(JSON.stringify(lease)).not.toContain(known.secret);
      expect(Bun.inspect(lease)).not.toContain(known.secret);
      let delivered = "";
      if (lease.kind === "granted")
        lease.grant.deliver((secret) => {
          delivered = secret;
        });
      expect(delivered).toBe(known.secret);
      expect(await port.lease("never-stored")).toEqual({
        kind: "missing",
        credential: "never-stored",
      });
    });

    if (
      known.program !== undefined &&
      known.ruleLimitMilliseconds !== undefined
    ) {
      const program = known.program;
      const ruleLimit = known.ruleLimitMilliseconds;
      test("runProgram runs a known program without returning output or secret, refuses short limits, and reports missing credentials", async () => {
        const port = make();
        const never = new AbortController().signal;
        const ran = await port.runProgram({
          program,
          credential: known.credential,
          longerThanMilliseconds: ruleLimit - 1,
          signal: never,
        });
        expect(ran).toEqual({ kind: "ended" });
        expect(JSON.stringify(ran)).not.toContain(known.secret);
        expect(Object.keys(ran)).toEqual(["kind"]);

        const shortLimit = await port.runProgram({
          program,
          credential: known.credential,
          longerThanMilliseconds: ruleLimit,
          signal: never,
        });
        expect(shortLimit.kind).toBe("refused");
        if (shortLimit.kind === "refused") {
          expect(shortLimit.cause).toContain(String(ruleLimit));
        }

        expect(
          await port.runProgram({
            program,
            credential: "never-stored",
            longerThanMilliseconds: ruleLimit - 1,
            signal: never,
          }),
        ).toEqual({ kind: "missing", credential: "never-stored" });

        expect(
          await port.runProgram({
            program,
            credential: known.credential,
            longerThanMilliseconds: ruleLimit - 1,
            signal: AbortSignal.abort(),
          }),
        ).toEqual({ kind: "stopped", by: "signal" });
      });
    }
  });
}

export function publishContract(
  adapter: string,
  make: () => {
    readonly port: PublishPort;
    readonly credentials: CredentialsPort;
  },
  feed: string,
): void {
  describe(`Publish Port contract: ${adapter}`, () => {
    test("a published Episode is found by Feed and guid, and publishing it again keeps one Episode", async () => {
      const { port, credentials } = make();
      const lease = await credentials.lease(port.credential);
      if (lease.kind !== "granted")
        throw new Error(`No Credential ${port.credential} for the contract.`);
      const target = parsed(FeedName.parse(feed));
      const guid = parsed(
        EpisodeGuid.parse("urn:uuid:0190a1b2-c3d4-7e5f-8a6b-0000000000c1"),
      );
      expect(await port.hasFeed(target)).toBe(true);
      expect(await port.hasFeed(parsed(FeedName.parse("never-a-feed")))).toBe(
        false,
      );
      const episode = {
        feed: target,
        guid,
        title: "made-up",
        audio: new Uint8Array([1, 2, 3]),
      };
      const first = await port.publish(episode, lease.grant);
      const again = await port.publish(episode, lease.grant);
      expect(again.audioAddress).toBe(first.audioAddress);
      expect((await port.find(target, guid))?.guid.text).toBe(guid.text);
    });
  });
}

export function keepContract(adapter: string, make: () => KeepPort): void {
  describe(`Keep Port contract: ${adapter}`, () => {
    test("a kept file has one link, the same after keeping it again, and a copy that was never kept has none", async () => {
      const keep = make();
      const copy = keepCopyFor({
        kind: "meme-image",
        artifact: `art-contract-${crypto.randomUUID()}`,
        bytes: new TextEncoder().encode("made-up picture bytes"),
        sourceText: "{}",
        provenance: { studio: "made-up" },
      });
      const target = {
        contentHash: copy.contentHash,
        path: "data/image.png",
      };
      expect(await keep.addressOf?.(target)).toMatchObject({
        kind: "not-found",
      });
      const { place } = await keep.put(copy);
      const first = await keep.addressOf?.({ ...target, place });
      expect(first?.kind === "found" ? first.link : "none").toMatch(
        /^https:\/\//,
      );
      await keep.put(copy);
      expect(await keep.addressOf?.(target)).toEqual(first);
      expect(
        await keep.addressOf?.({ ...target, place: "made-up-other-place" }),
      ).toMatchObject({ kind: "not-found" });
    });

    test("a readable copy is looked up by name and MD5, uploaded once, and never replaced by another picture", async () => {
      const keep = make();
      if (
        keep.lookReadable === undefined ||
        keep.putReadable === undefined ||
        keep.keepFolder === undefined
      )
        return;
      const folder = keep.keepFolder;
      const fileName = `Beach umbrella contract ${crypto.randomUUID().slice(0, 8)} (2026-12-24).png`;
      const firstBytes = new TextEncoder().encode("made-up-first-picture");
      const secondBytes = new TextEncoder().encode("made-up-second-picture");
      const firstMd5 = md5Of(firstBytes);
      const secondMd5 = md5Of(secondBytes);

      const before = await keep.lookReadable({
        folder,
        fileName,
        md5: firstMd5,
      });
      expect(before).toMatchObject({
        kind: "ready",
        file: { kind: "free" },
      });

      const uploaded = await keep.putReadable({
        folder,
        fileName,
        bytes: firstBytes,
        md5: firstMd5,
      });
      expect(uploaded.fileName).toBe(fileName);
      expect(uploaded.link).toMatch(/^https:\/\//);

      const again = await keep.putReadable({
        folder,
        fileName,
        bytes: firstBytes,
        md5: firstMd5,
      });
      expect(again).toEqual(uploaded);

      expect(
        await keep.lookReadable({ folder, fileName, md5: firstMd5 }),
      ).toMatchObject({
        kind: "ready",
        file: { kind: "same", link: uploaded.link },
      });
      expect(
        await keep.lookReadable({ folder, fileName, md5: secondMd5 }),
      ).toMatchObject({
        kind: "ready",
        file: { kind: "taken" },
      });
    });

    test("a kept copy is found by the SHA-256 of its manifest, and keeping it again keeps one copy", async () => {
      const keep = make();
      const copy = keepCopyFor({
        kind: "audio-overview",
        artifact: `art-contract-${crypto.randomUUID()}`,
        bytes: new TextEncoder().encode("made-up audio bytes"),
        sourceText: "# Made up\n",
        provenance: { sourceName: "made-up.md" },
      });
      const manifest = copy.files.find(
        (file) => file.path === "manifest-sha256.txt",
      );
      const hash = new Bun.CryptoHasher("sha256")
        .update(manifest?.bytes ?? new Uint8Array())
        .digest("hex");
      expect(copy.contentHash).toBe(hash);
      expect({
        ready: await keep.ready(),
        contentHash: keep.capabilities.contentHash,
      }).toEqual({ ready: { kind: "ready" }, contentHash: "sha256" });
      const first = await keep.put(copy);
      const again = await keep.put(copy);
      expect(again).toEqual(first);
      expect(await keep.find(copy)).toEqual(first);
      expect(
        await keep.find({ ...copy, contentHash: "f".repeat(64) }),
      ).toBeUndefined();
      expect(
        await keep.check({
          contentHash: hash,
          entries: keepCheckEntriesOf(copy),
          place: first.place,
        }),
      ).toEqual({ kind: "valid", place: first.place });
      expect(
        await keep.bin({
          contentHash: hash,
          place: first.place,
          ...(keep.keepFolder === undefined
            ? {}
            : { keepFolder: keep.keepFolder }),
        }),
      ).toEqual({ kind: "moved", place: first.place });
      expect(
        await keep.bin({
          contentHash: hash,
          place: first.place,
          ...(keep.keepFolder === undefined
            ? {}
            : { keepFolder: keep.keepFolder }),
        }),
      ).toEqual({ kind: "in-bin", place: first.place });
      expect(
        await keep.bin({
          contentHash: "e".repeat(64),
          ...(keep.keepFolder === undefined
            ? {}
            : { keepFolder: keep.keepFolder }),
        }),
      ).toEqual({ kind: "missing" });
    });
  });
}
