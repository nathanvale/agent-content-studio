import { describe, expect, test } from "bun:test";
import {
  estimatePrice,
  ImageCount,
  ImagePrompt,
  type ImageRequest,
  parseCustomSize,
  sizeStability,
} from "../../src/studio/image-options.ts";

const prompt = ImagePrompt.parse(
  "a small white bichon frise in a watercolour comic panel",
);
const four = ImageCount.parse(4);

describe("image options", () => {
  test("an A4 portrait page at 2480x3504 is refused for its pixel count", () => {
    expect(parseCustomSize(2480, 3504).ok).toBe(false);
  });

  test("a 1664x2352 A4 page is accepted and is experimental on 2.5 models", () => {
    const size = parseCustomSize(1664, 2352);
    expect(size.ok).toBe(true);
    if (!size.ok) return;
    expect(sizeStability("gpt-image-2.5-sunburst", size.value)).toBe(
      "experimental",
    );
    expect(sizeStability("gpt-image-2", size.value)).toBe("stable");
  });

  test("edges that are not multiples of 16, or wider than 3:1, are refused", () => {
    expect(parseCustomSize(1000, 1024).ok).toBe(false);
    expect(parseCustomSize(3840, 1024).ok).toBe(false);
  });

  test("four draft images at 1024x1024 cost the published four times $0.006", () => {
    if (!prompt.ok || !four.ok) throw new Error("fixture did not parse");
    const draft: ImageRequest = {
      model: "gpt-image-2",
      quality: "low",
      prompt: prompt.value,
      size: { kind: "preset", size: "1024x1024" },
      moderation: "auto",
      streaming: { kind: "final-only" },
      references: [],
      output: { format: "png", background: "transparent" },
      count: four.value,
      edit: { kind: "new-image" },
    };
    const price = estimatePrice(draft);
    expect(price.kind).toBe("published");
    if (price.kind !== "published") return;
    expect(price.total.dollars).toBeCloseTo(0.024, 6);
  });

  test("Sunburst prices are reported as unpublished, not guessed", () => {
    if (!prompt.ok) throw new Error("fixture did not parse");
    const premium: ImageRequest = {
      model: "gpt-image-2.6-sunburst",
      quality: "max",
      complexity: "high",
      prompt: prompt.value,
      size: { kind: "auto" },
      moderation: "auto",
      streaming: { kind: "with-partials", partials: 2 },
      references: [],
      output: { format: "svg" },
      edit: { kind: "new-image" },
    };
    expect(estimatePrice(premium).kind).toBe("unpublished");
  });
});
