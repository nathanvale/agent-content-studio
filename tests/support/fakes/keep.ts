import type { KeepCopy } from "../../../src/keep/rules.ts";
import type { KeepPort } from "../../../src/shared/ports.ts";
import type { KeptCopy } from "./ports.ts";

type Script = { readonly rateLimitPuts?: number };

export class FakeKeep implements KeepPort {
  readonly capabilities = {
    keep: "fake",
    contentHash: "sha256",
    checksum: "none",
    bagIt: true,
  } as const;
  readonly calls: string[] = [];
  readonly puts: KeepCopy[] = [];
  private readonly kept = new Map<string, KeptCopy>();
  private rateLimited: number;
  constructor(script: Script = {}) {
    this.rateLimited = script.rateLimitPuts ?? 0;
  }
  ready(): Promise<Awaited<ReturnType<KeepPort["ready"]>>> {
    return Promise.resolve({ kind: "ready" });
  }
  put(copy: KeepCopy): Promise<KeptCopy> {
    this.calls.push(`put ${copy.name}`);
    if (this.rateLimited > 0) {
      this.rateLimited -= 1;
      return Promise.reject(new Error("The Keep Port is rate limited."));
    }
    this.puts.push(copy);
    const found = this.kept.get(copy.contentHash) ?? {
      name: copy.name,
      contentHash: copy.contentHash,
    };
    this.kept.set(copy.contentHash, found);
    return Promise.resolve(found);
  }
  find(contentHash: string): Promise<KeptCopy | undefined> {
    this.calls.push(`find ${contentHash}`);
    return Promise.resolve(this.kept.get(contentHash));
  }
}
