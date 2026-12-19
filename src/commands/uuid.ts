export function uuidFrom(milliseconds: number, random: Uint8Array): string {
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 0 ||
    milliseconds >= 2 ** 48
  )
    throw new RangeError(
      `uuidFrom takes a whole number of milliseconds from 0 to 2^48 - 1, not ${String(milliseconds)}; pass Date.now().`,
    );
  if (random.length < 10)
    throw new RangeError(
      `uuidFrom takes at least 10 random bytes, not ${String(random.length)}; pass crypto.getRandomValues(new Uint8Array(10)).`,
    );
  const bytes = new Uint8Array(16);
  let time = milliseconds;
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes.set(random.subarray(0, 10), 6);
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
