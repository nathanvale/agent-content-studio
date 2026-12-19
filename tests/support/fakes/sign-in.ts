import type { SignInPort } from "../../../src/shared/ports.ts";
import type { SignInState } from "../../../src/studio/rules.ts";

export class FakeSignIn implements SignInPort {
  readonly calls: string[] = [];
  private readonly state: SignInState;
  constructor(
    state: SignInState = { kind: "signed-in", account: "made-up-account" },
  ) {
    this.state = state;
  }
  check(): Promise<SignInState> {
    this.calls.push("check");
    return Promise.resolve(this.state);
  }
}
