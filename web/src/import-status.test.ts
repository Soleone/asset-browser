import { expect, test } from "vite-plus/test";
import { broughtIn } from "@/ImportStatus";

const live = { imported: 0, folders: { files: 0, waiting: 0, failed: 0 } };

test("import.folders: files from folders are counted, not only Fab packs", () => {
  expect(broughtIn(live)).toBe(", 0 packs imported");
  expect(broughtIn({ ...live, folders: { files: 5, waiting: 2, failed: 1 } })).toBe(
    ", 2 of 5 files in your folders ready, 1 left out",
  );
  expect(broughtIn({ imported: 3, folders: { files: 5, waiting: 0, failed: 0 } })).toBe(
    ", 3 packs imported, 5 of 5 files in your folders ready",
  );
});
