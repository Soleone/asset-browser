import type { AgentEntry } from "@soleone/agent-host/client";
import { expect, test, vi } from "vite-plus/test";
import { assetReferences, panelMessages } from "@/agent/messages";

const call = (id: string, name: string, args: Record<string, unknown>) =>
  ({ type: "toolCall", id, name, arguments: args }) as const;
const result = (toolCallId: string, text: string, isError = false): AgentEntry => ({
  role: "toolResult",
  toolCallId,
  content: [{ type: "text", text }],
  isError,
});

test("agent.ask: lookups show as steps that say how they went", () => {
  const entries: AgentEntry[] = [
    { role: "user", content: "Any doors?" },
    {
      role: "assistant",
      content: [
        call("1", "search_assets", { query: "door" }),
        call("2", "get_list", { list: "crypt" }),
        call("3", "get_selection", {}),
      ],
    },
    result("1", "[]"),
    result("2", "No such list", true),
  ];
  const labels = (busy: boolean) =>
    panelMessages(entries, busy)[1].tools?.map(({ label, status }) => [label, status]);
  expect(labels(true)).toEqual([
    ["Searched for “door”", "complete"],
    ["Failed to read list “crypt”", "error"],
    ["Reading your selection", "running"],
  ]);
  expect(labels(false)?.[2]).toEqual(["Failed to read your selection", "error"]);
});

test("agent.chips: asset links open the asset, other links stay plain", () => {
  const open = vi.fn();
  const references = assetReferences(open);
  const door = references("asset:pack-1/%2FGame%2FDoors%2FSM_Door.SM_Door");
  expect(door?.title).toBe("Open SM_Door");
  door?.onOpen();
  expect(open).toHaveBeenCalledWith("pack-1", "/Game/Doors/SM_Door.SM_Door");
  expect(references("asset:C%3A%5Csounds/steps%2Fwood%20%281%29.wav")?.title).toBe(
    "Open wood (1).wav",
  );
  expect(references("https://example.com")).toBeUndefined();
  expect(references("asset:broken")).toBeUndefined();
  expect(references("asset:a/%E0%A4%A")).toBeUndefined();
});
