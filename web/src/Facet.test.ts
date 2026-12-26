import { expect, test } from "vite-plus/test";
import { listedSelectionAction } from "@/Facet";

test("browse.filter: select all toggles listed items at the top level, in pack source sub-tabs, and under search", () => {
  expect(
    listedSelectionAction([], ["gen-1", "gen-2", "fab-1"], { source: "All", searched: false }),
  ).toEqual({
    label: "Select all",
    next: ["gen-1", "gen-2", "fab-1"],
  });

  expect(
    listedSelectionAction(["gen-1", "gen-2", "fab-1"], ["gen-1", "gen-2", "fab-1"], {
      source: "All",
      searched: false,
    }),
  ).toEqual({
    label: "Deselect all",
    next: [],
  });

  expect(
    listedSelectionAction(["fab-1"], ["gen-1", "gen-2"], {
      source: "Generated",
      searched: false,
    }),
  ).toEqual({
    label: "Select all Generated",
    next: ["fab-1", "gen-1", "gen-2"],
  });

  expect(
    listedSelectionAction(["fab-1", "gen-1", "gen-2"], ["gen-1", "gen-2"], {
      source: "Generated",
      searched: false,
    }),
  ).toEqual({
    label: "Deselect Generated",
    next: ["fab-1"],
  });

  expect(
    listedSelectionAction(["fab-1"], ["gen-1"], { source: "Generated", searched: true }),
  ).toEqual({
    label: "Select all listed",
    next: ["fab-1", "gen-1"],
  });

  expect(
    listedSelectionAction(["fab-1", "gen-1"], ["gen-1"], { source: "Generated", searched: true }),
  ).toEqual({
    label: "Deselect listed",
    next: ["fab-1"],
  });
});
