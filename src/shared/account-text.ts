const accountAddress =
  /(?<![^\s@<>"'`(),;:=/&?#[\]{}|\\])[^\s@<>"'`(),;:=/&?#[\]{}|\\]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+/giu;

export function removeAccounts(text: string): string {
  return text.replaceAll(accountAddress, "<an account>");
}

export function removeKeepAccount(text: string, account: string): string {
  return removeAccounts(
    text.replaceAll(new RegExp(RegExp.escape(account), "gi"), "<keep-account>"),
  );
}
