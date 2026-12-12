import { expect, test } from "vite-plus/test";
import { assetCopyPath, uploadedReference } from "@/api";

test("generate.reference: preserve PNG bytes and reject a renamed file", () => {
  const png = "iVBORw0KGgoAAAANSUhEUg==";
  expect(uploadedReference(`data:image/png;base64,${png}`)).toBe(png);
  expect(() => uploadedReference("data:image/png;base64,SGVsbG8=")).toThrow(/PNG/);
});

test("browse.copy-path: folder assets copy the full original file path", () => {
  const file = "D:\\Sound Library\\audio\\ui-audio\\click.ogg";
  expect(assetCopyPath({ path: "click.ogg", metadata: { file } })).toBe(file);
});

test("browse.copy-path: Unreal assets keep their object path", () => {
  const path = "/Game/Props/SM_Chair.SM_Chair";
  expect(assetCopyPath({ path, metadata: {} })).toBe(path);
});
