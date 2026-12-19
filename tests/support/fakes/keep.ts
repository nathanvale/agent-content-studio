import type { KeepBag, KeepPort } from "../../../src/shared/ports.ts";
import type { KeptBag } from "./ports.ts";

export class FakeKeep implements KeepPort {
  readonly puts: KeepBag[] = [];
  private readonly kept = new Map<string, KeptBag>();
  put(pack: KeepBag): Promise<KeptBag> {
    this.puts.push(pack);
    const found = this.kept.get(pack.contentHash) ?? {
      name: pack.name,
      contentHash: pack.contentHash,
    };
    this.kept.set(pack.contentHash, found);
    return Promise.resolve(found);
  }
  find(contentHash: string): Promise<KeptBag | undefined> {
    return Promise.resolve(this.kept.get(contentHash));
  }
}
