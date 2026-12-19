import type { SignInPort } from "../../../src/shared/ports.ts";
import type { SignInState } from "./ports.ts";

export class FakeSignIn implements SignInPort {
  state: SignInState;
  checks = 0;
  constructor(
    state: SignInState = { kind: "signed-in", account: "made-up-account" },
  ) {
    this.state = state;
  }
  check(): Promise<SignInState> {
    this.checks += 1;
    return Promise.resolve(this.state);
  }
}
