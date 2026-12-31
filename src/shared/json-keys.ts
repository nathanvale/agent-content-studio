const jsonPart = /"(?:[^"\\]|\\.)*"|[{}[\]:,]/g;

export function hasKeyProblem(jsonText: string): boolean {
  const open: (Set<string> | null)[] = [];
  let text: string | null = null;
  for (const [part] of jsonText.matchAll(jsonPart)) {
    if (part === "{") open.push(new Set());
    else if (part === "[") open.push(null);
    else if (part === "}" || part === "]") open.pop();
    else if (part === ":" && text !== null) {
      const key = String(JSON.parse(text));
      const keys = open.at(-1);
      if (keys?.has(key) === true) return true;
      keys?.add(key);
    }
    text = part.startsWith('"') ? part : null;
  }
  return false;
}
