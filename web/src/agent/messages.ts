import type { AgentEntry, AgentPart } from "@soleone/agent-host/client";
import {
  piStep,
  type AgentMessage,
  type AgentReference,
  type AgentTool,
  type PiStep,
} from "@/components/soleone/agent";

const quoted = (key: string) => (args: Record<string, unknown>) =>
  args[key] ? `for “${args[key] as string}”` : "the catalog";

const count = (assets: unknown) => {
  const n = Array.isArray(assets) ? assets.length : 0;
  return n === 1 ? "1 asset" : `${n || ""} assets`.trim();
};

const steps: Record<string, PiStep> = {
  search_assets: {
    verbs: { running: "Searching", complete: "Searched", error: "Failed to search" },
    subject: quoted("query"),
  },
  get_selection: {
    verbs: { running: "Reading", complete: "Read", error: "Failed to read" },
    subject: () => "your selection",
  },
  get_asset: {
    verbs: { running: "Looking at", complete: "Looked at", error: "Failed to look at" },
    subject: ({ link }) => (typeof link === "string" && parseAssetLink(link)?.name) || "an asset",
  },
  list_packs: {
    verbs: { running: "Listing", complete: "Listed", error: "Failed to list" },
    subject: () => "packs and lists",
  },
  tag_assets: {
    verbs: { running: "Updating", complete: "Updated", error: "Failed to update" },
    subject: ({ links }) => `tags on ${count(links)}`,
  },
  change_list: {
    verbs: { running: "Updating", complete: "Updated", error: "Failed to update" },
    subject: ({ list }) => (list ? `list “${list as string}”` : "a list"),
  },
  show_in_grid: {
    verbs: { running: "Showing", complete: "Showed", error: "Failed to show" },
    subject: ({ links }) => `${links ? count(links) : "assets"} in the grid`,
  },
  propose_generation: {
    verbs: { running: "Proposing", complete: "Proposed", error: "Failed to propose" },
    subject: ({ items }) => count(items),
  },
  get_generations: {
    verbs: { running: "Checking", complete: "Checked", error: "Failed to check" },
    subject: () => "what is being generated",
  },
  get_list: {
    verbs: { running: "Reading", complete: "Read", error: "Failed to read" },
    subject: ({ list }) => `list “${list as string}”`,
  },
};

/** The asset an `asset:<pack>/<path>` link names, both parts URL-encoded. */
function parseAssetLink(link: string) {
  const [, pack, path] = link.match(/asset:([^/)\s]+)\/([^/)\s]+)/) ?? [];
  if (!path) return undefined;
  try {
    const decoded = decodeURIComponent(path);
    // An Unreal path ends in "/Name.Name", a file's in its own name.
    const file = decoded.split(/[\\/]/).at(-1)!;
    const [name, object] = file.split(".");
    return {
      pack: decodeURIComponent(pack),
      path: decoded,
      name: name === object ? name : file,
    };
  } catch {
    // The agent copied the link wrong, so it stays plain text.
    return undefined;
  }
}

/** Draws the agent's asset links as chips that open the asset. */
export const assetReferences =
  (open: (pack: string, path: string) => void) =>
  (href: string): AgentReference | undefined => {
    const asset = href.startsWith("asset:") ? parseAssetLink(href) : undefined;
    return asset && { title: `Open ${asset.name}`, onOpen: () => open(asset.pack, asset.path) };
  };

/** The conversation as the panel draws it: tool results move into the call they answer. */
export function panelMessages(entries: AgentEntry[], busy: boolean): AgentMessage[] {
  const results = new Map(
    entries.flatMap((entry) => (entry.role === "toolResult" ? [[entry.toolCallId, entry]] : [])),
  );
  return entries.flatMap((entry, index): AgentMessage[] => {
    if (entry.role === "toolResult") return [];
    const id = String(index);
    if (entry.role === "user") {
      const parts = typeof entry.content === "string" ? [] : entry.content;
      const images = parts.flatMap((part) => (part.type === "image" ? [part] : []));
      return [{ id, role: "user", text: textOf(entry.content), images }];
    }
    const tools = entry.content.flatMap((part): AgentTool[] => {
      if (part?.type !== "toolCall") return [];
      const result = results.get(part.id);
      // A call without a result after the run ended was cut off.
      const status = result ? (result.isError ? "error" : "complete") : busy ? "running" : "error";
      const output = result && textOf(result.content);
      const { name, arguments: args } = part;
      return [
        {
          id: part.id,
          name,
          status,
          output,
          arguments: args,
          ...piStep(part, status, output, steps),
        },
      ];
    });
    const error = entry.stopReason === "error" && `**Error:** ${entry.errorMessage}`;
    const text = [textOf(entry.content), error].filter(Boolean).join("\n\n");
    return [{ id, role: "assistant", text, tools }];
  });
}

/** A part still streaming can leave gaps before it. */
function textOf(content: string | AgentPart[]) {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part?.type === "text" ? [part.text] : [])).join("\n\n");
}
