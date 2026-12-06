import { expect, test } from "vite-plus/test";
import { assetCopyPath } from "@/api";

test("browse.copy-path: folder assets copy the full original file path", () => {
  const file = "D:\\Sound Library\\audio\\ui-audio\\click.ogg";
  expect(assetCopyPath({ path: "click.ogg", metadata: { file } })).toBe(file);
});

test("browse.copy-path: Unreal assets keep their object path", () => {
  const path = "/Game/Props/SM_Chair.SM_Chair";
  expect(assetCopyPath({ path, metadata: {} })).toBe(path);
});
