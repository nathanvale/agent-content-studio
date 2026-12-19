import { describe, expect, test } from "bun:test";
import { EpisodeGuid, FeedName } from "../../../src/episode/rules.ts";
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
  known: { readonly credential: string; readonly secret: string },
): void {
  describe(`Credentials Port contract: ${adapter}`, () => {
    test("a known Credential is granted without exposing its secret, and an unknown one is missing", async () => {
      const port = make();
      const lease = await port.lease(known.credential);
      expect(lease.kind).toBe("granted");
      expect(JSON.stringify(lease)).not.toContain(known.secret);
      expect(Bun.inspect(lease)).not.toContain(known.secret);
      expect(await port.lease("never-stored")).toEqual({
        kind: "missing",
        credential: "never-stored",
      });
    });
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
    test("a released Episode is found by Feed and guid, and releasing it again keeps one Episode", async () => {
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
      const first = await port.release(episode, lease.grant);
      const again = await port.release(episode, lease.grant);
      expect(again.audioAddress).toBe(first.audioAddress);
      expect((await port.find(target, guid))?.guid.text).toBe(guid.text);
    });
  });
}

export function keepContract(adapter: string, make: () => KeepPort): void {
  describe(`Keep Port contract: ${adapter}`, () => {
    test("a kept package is found by content hash, and keeping it again keeps one copy", async () => {
      const keep = make();
      const pack = {
        name: "art-contract-000000000000",
        contentHash: "0".repeat(64),
        files: [
          {
            path: "bagit.txt",
            bytes: new TextEncoder().encode("BagIt-Version: 1.0\n"),
          },
        ],
      };
      const first = await keep.put(pack);
      const again = await keep.put(pack);
      expect(again).toEqual(first);
      expect(await keep.find(pack.contentHash)).toEqual(first);
      expect(await keep.find("f".repeat(64))).toBeUndefined();
    });
  });
}
