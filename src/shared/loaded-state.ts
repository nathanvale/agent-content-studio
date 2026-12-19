export function loadedState<F>(
  history:
    | { readonly ok: true; readonly history: { readonly facts: F } }
    | { readonly ok: false; readonly reason: string },
): { readonly facts: F | null; readonly unreadable: string | null } {
  return history.ok
    ? { facts: history.history.facts, unreadable: null }
    : {
        facts: null,
        unreadable: `The history of this change is ${history.reason}; run state report again, and if it stays ${history.reason}, inspect the state journal by hand.`,
      };
}
