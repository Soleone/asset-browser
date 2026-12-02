import { expect, test } from "vite-plus/test";
import { activePreviews, initialPreviewMode } from "./browse-preview";

test("preview.browse-mode: defaults to hover except for reduced motion and honors a saved choice", () => {
  expect(initialPreviewMode(null, false)).toBe("hover");
  expect(initialPreviewMode(null, true)).toBe("thumbnails");
  expect(initialPreviewMode("live", true)).toBe("live");
  expect(initialPreviewMode("thumbnails", false)).toBe("thumbnails");
});

test("preview.browse-mode: thumbnails never play and hover only plays the targeted card", () => {
  expect(activePreviews("thumbnails", ["a", "b"], "b")).toEqual([]);
  expect(activePreviews("hover", ["a", "b"], null)).toEqual([]);
  expect(activePreviews("hover", ["a", "b"], "b")).toEqual(["b"]);
});

test("preview.browse-live: limits playback to four visible cards and prioritizes a visible hover", () => {
  const visible = ["a", "b", "c", "d", "e"];
  expect(activePreviews("live", visible, "f")).toEqual(["a", "b", "c", "d"]);
  expect(activePreviews("live", visible, "e")).toEqual(["e", "a", "b", "c"]);
  expect(activePreviews("live", ["e", "f"], "a")).toEqual(["e", "f"]);
});
