import type {
  CredentialGrant,
  CredentialsPort,
} from "../../../src/shared/ports.ts";
import type { CredentialLease } from "./ports.ts";

class FakeGrant implements CredentialGrant {
  readonly credential: string;
  readonly #secret: string;
  constructor(credential: string, secret: string) {
    this.credential = credential;
    this.#secret = secret;
  }
  deliver(into: (secret: string) => void): void {
    into(this.#secret);
  }
}

type Script = {
  readonly forgetAfterLeases?: number;
  readonly failAfterLeases?: number;
  readonly holdLease?: { readonly at: number; readonly until: Promise<void> };
};

export class FakeCredentials implements CredentialsPort {
  readonly calls: string[] = [];
  private readonly secrets: ReadonlyMap<string, string>;
  private readonly script: Script;
  constructor(secrets: ReadonlyMap<string, string>, script: Script = {}) {
    this.secrets = secrets;
    this.script = script;
  }
  async lease(credential: string): Promise<CredentialLease> {
    this.calls.push(`lease ${credential}`);
    const count = this.calls.length;
    const { holdLease, forgetAfterLeases, failAfterLeases } = this.script;
    if (holdLease !== undefined && holdLease.at === count)
      await holdLease.until;
    if (failAfterLeases !== undefined && count > failAfterLeases)
      throw new Error(
        `The Credentials Port failed while it held ${this.secrets.get(credential) ?? "nothing"}.`,
      );
    const secret =
      forgetAfterLeases !== undefined && count > forgetAfterLeases
        ? undefined
        : this.secrets.get(credential);
    return secret === undefined
      ? { kind: "missing", credential }
      : { kind: "granted", grant: new FakeGrant(credential, secret) };
  }
}
