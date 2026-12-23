const part = "[^\\s@<>\"'`(),;:=/&?#[\\]{}|\\\\]";
const start = `(?<!${part})(?<!${part}')`;
const accountAddress = new RegExp(
  `${start}${part}+(?:'${part}+)*(?:@|%40)(?:[\\p{L}\\p{N}-]+\\.)+\\p{L}[\\p{L}\\p{N}-]+`,
  "giu",
);

export function removeAccounts(text: string): string {
  return text.replaceAll(accountAddress, "<an account>");
}

export function removeKeepAccount(text: string, account: string): string {
  const whole = new RegExp(
    `${start}${RegExp.escape(account)}(?!\\.?[\\p{L}\\p{N}-])`,
    "giu",
  );
  return removeAccounts(text.replaceAll(whole, "<keep-account>"));
}
