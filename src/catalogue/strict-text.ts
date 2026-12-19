type StrictDecodeResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "not-utf8"; readonly cause: TypeError };

type StrictJsonResult =
  | { readonly kind: "ok"; readonly value: unknown }
  | { readonly kind: "not-utf8"; readonly cause: TypeError }
  | { readonly kind: "not-json"; readonly cause: SyntaxError };

const strictUtf8Decoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

export function decodeStrict(bytes: Uint8Array): StrictDecodeResult {
  try {
    return { kind: "ok", text: strictUtf8Decoder.decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) return { kind: "not-utf8", cause: error };
    throw error;
  }
}

export function parseStrictJson(bytes: Uint8Array): StrictJsonResult {
  const decoded = decodeStrict(bytes);
  if (decoded.kind === "not-utf8") return decoded;
  const body = decoded.text.startsWith("﻿")
    ? decoded.text.slice(1)
    : decoded.text;
  try {
    const value: unknown = JSON.parse(body);
    return { kind: "ok", value };
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: "not-json", cause: error };
    throw error;
  }
}
