import type { CheckReport, KeepSetupCheck } from "../../../src/doctor/rules.ts";
import { keepChecks } from "../../../src/keep/rules.ts";
import type { KeepCopy } from "../../../src/keep/rules.ts";
import type { KeepPort } from "../../../src/shared/ports.ts";
import type { KeptCopy } from "./ports.ts";

type Script = {
  readonly rateLimitPuts?: number;
  readonly findsBeforeError?: number;
};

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
  private readonly findsBeforeError: number;
  private finds = 0;
  constructor(script: Script = {}) {
    this.rateLimited = script.rateLimitPuts ?? 0;
    this.findsBeforeError = script.findsBeforeError ?? Infinity;
  }
  checks(reports: Partial<Record<KeepSetupCheck, CheckReport>> = {}) {
    const lookOf = (id: KeepSetupCheck) => () => {
      const passing: CheckReport = {
        status: "pass",
        cause: `fake ${id}`,
        repair: null,
      };
      return Promise.resolve(reports[id] ?? passing);
    };
    return keepChecks({
      "keep.client.present": lookOf("keep.client.present"),
      "keep.account.signed-in": lookOf("keep.account.signed-in"),
      "keep.folder.ready": lookOf("keep.folder.ready"),
    });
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
    this.finds += 1;
    if (this.finds > this.findsBeforeError)
      return Promise.reject(new Error("The Keep Port lost its connection."));
    return Promise.resolve(this.kept.get(contentHash));
  }
}
