import type {
  CredentialGrant,
  CredentialsPort,
} from "../../../src/shared/ports.ts";
import type { CredentialLease } from "./ports.ts";

export class FakeGrant implements CredentialGrant {
  readonly credential: string;
  readonly #secret: string;
  constructor(credential: string, secret: string) {
    this.credential = credential;
    this.#secret = secret;
  }
  opens(secret: string): boolean {
    return this.#secret === secret;
  }
}

export class FakeCredentials implements CredentialsPort {
  readonly leases: string[] = [];
  private readonly secrets: ReadonlyMap<string, string>;
  constructor(secrets: ReadonlyMap<string, string>) {
    this.secrets = secrets;
  }
  lease(credential: string): Promise<CredentialLease> {
    this.leases.push(credential);
    const secret = this.secrets.get(credential);
    return Promise.resolve(
      secret === undefined
        ? { kind: "missing", credential }
        : { kind: "granted", grant: new FakeGrant(credential, secret) },
    );
  }
}
