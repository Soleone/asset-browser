import { expect, test } from "vite-plus/test";
import { activePreviews, initialPreviewMode, previewNeighbors } from "./browse-preview";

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

test("preview.browse-live: plays every visible card, but no offscreen cards", () => {
  const visible = ["a", "b", "c", "d", "e", "f", "g"];
  expect(activePreviews("live", visible, "h")).toEqual(visible);
  expect(activePreviews("live", ["e", "f"], "a")).toEqual(["e", "f"]);
});

test("preview.browse-mode: preloads the nearest 3D assets on either side of the active one", () => {
  const keys = ["a", "b", "c", "d", "e"];
  expect(previewNeighbors(keys, "c")).toEqual(["b", "d"]);
  expect(previewNeighbors(keys, "a")).toEqual(["b"]);
  expect(previewNeighbors(keys, "e")).toEqual(["d"]);
});
