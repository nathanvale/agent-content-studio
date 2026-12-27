export type PictureShape = {
  readonly width: number;
  readonly rows: number;
  readonly rowBytes: number;
};

function paeth(left: number, above: number, upperLeft: number): number {
  const base = left + above - upperLeft;
  const distLeft = Math.abs(base - left);
  const distAbove = Math.abs(base - above);
  const distUpperLeft = Math.abs(base - upperLeft);
  if (distLeft <= distAbove && distLeft <= distUpperLeft) return left;
  return distAbove <= distUpperLeft ? above : upperLeft;
}

function unfilterRow(
  filter: number,
  raw: Uint8Array,
  rawOffset: number,
  previous: Uint8Array,
  rowBytes: number,
): Uint8Array {
  const row = new Uint8Array(rowBytes);
  for (let i = 0; i < rowBytes; i += 1) {
    const byte = raw[rawOffset + i] ?? 0;
    const left = i > 0 ? (row[i - 1] ?? 0) : 0;
    const above = previous[i] ?? 0;
    const upperLeft = i > 0 ? (previous[i - 1] ?? 0) : 0;
    if (filter === 0) row[i] = byte;
    else if (filter === 1) row[i] = (byte + left) & 0xff;
    else if (filter === 2) row[i] = (byte + above) & 0xff;
    else if (filter === 3) row[i] = (byte + ((left + above) >> 1)) & 0xff;
    else row[i] = (byte + paeth(left, above, upperLeft)) & 0xff;
  }
  return row;
}

function markRow(
  row: Uint8Array,
  width: number,
  bitDepth: number,
  used: Uint8Array,
): void {
  const pixelsPerByte = 8 / bitDepth;
  const mask = (1 << bitDepth) - 1;
  for (let col = 0; col < width; col += 1) {
    const byte = row[Math.floor(col / pixelsPerByte)] ?? 0;
    const shift = 8 - bitDepth - (col % pixelsPerByte) * bitDepth;
    used[(byte >> shift) & mask] = 1;
  }
}

function usedEntries(
  raw: Uint8Array,
  shapes: readonly PictureShape[],
  bitDepth: number,
): Uint8Array {
  const used = new Uint8Array(256);
  let offset = 0;
  for (const { width, rows, rowBytes } of shapes) {
    let previous: Uint8Array = new Uint8Array(rowBytes);
    for (let r = 0; r < rows; r += 1) {
      const row = unfilterRow(
        raw[offset] ?? 0,
        raw,
        offset + 1,
        previous,
        rowBytes,
      );
      markRow(row, width, bitDepth, used);
      previous = row;
      offset += 1 + rowBytes;
    }
  }
  return used;
}

export function pictureBytesFor(
  raw: Uint8Array,
  shapes: readonly PictureShape[],
  bitDepth: number,
  plte: Uint8Array,
  trns: Uint8Array | null,
):
  | {
      readonly ok: true;
      readonly plte: Uint8Array;
      readonly trns: Uint8Array | null;
    }
  | { readonly ok: false; readonly cause: string } {
  const used = usedEntries(raw, shapes, bitDepth);
  const paletteEntries = plte.length / 3;
  for (let entry = paletteEntries; entry < used.length; entry += 1) {
    if (used[entry] === 1)
      return {
        ok: false,
        cause: "An indexed PNG pixel points past the end of its PLTE palette",
      };
  }
  const cleanPlte = new Uint8Array(plte.length);
  for (let entry = 0; entry < paletteEntries; entry += 1) {
    if (used[entry] !== 1) continue;
    cleanPlte.set(plte.subarray(entry * 3, entry * 3 + 3), entry * 3);
  }
  if (trns === null) return { ok: true, plte: cleanPlte, trns: null };
  const cleanTrns = new Uint8Array(trns.length);
  for (let entry = 0; entry < trns.length; entry += 1)
    if (used[entry] === 1) cleanTrns[entry] = trns[entry] ?? 0;
  return { ok: true, plte: cleanPlte, trns: cleanTrns };
}
