import { describe, expect, it, vi } from "vitest";
import { compactText } from "../compact-text";

const notice = "\n[omitted]";

describe("compact review text", () => {
  it.each([
    { kind: "line", bytes: 20, lines: 1 },
    { kind: "UTF-8 byte", bytes: 2, lines: 4 },
  ])("stops reading bodies at the exact $kind limit", ({ bytes, lines }) => {
    const body = vi.fn(() => "unneeded");
    const limit = { bytes, lines };

    expect(compactText(["é", body], limit, notice)).toBe(`é${notice}`);
    expect(body).not.toHaveBeenCalled();
    expect(compactText(["é"], limit, notice)).toBe("é");
  });

  it("keeps whole lines and does not skip an oversized line to find shorter text", () => {
    const later = vi.fn(() => "x");
    expect(compactText(["a\nlong line\nb", later], { bytes: 5, lines: 4 }, notice)).toBe(
      `a${notice}`,
    );
    expect(later).not.toHaveBeenCalled();
  });
});
