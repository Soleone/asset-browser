import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { briefFor, preview } from "./review.mjs";
import { directorPrompt } from "./prompt.ts";

const commands = new Map([
  [
    "pi",
    [
      "-p",
      "--mode",
      "text",
      "--offline",
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-themes",
      "--system-prompt",
      "You are a game asset director. Reply only with the requested JSON.",
    ],
  ],
  [
    "claude",
    [
      "-p",
      "--safe-mode",
      "--restricted",
      "--strict-mcp-config",
      "--tools",
      "",
      "--permission-mode",
      "dontAsk",
      "--no-session-persistence",
      "--output-format",
      "text",
    ],
  ],
]);

async function run(agent, args, prompt) {
  const cwd = await mkdtemp(join(tmpdir(), "motion-direct-"));
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(
        agent,
        args,
        { cwd, timeout: 90000, maxBuffer: 65536 },
        (error, out) => (error ? reject(error) : resolve(out)),
      );
      child.stdin.on("error", reject);
      child.stdin.end(prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function suggest({ agent, snapshot, confirmedPrompt }, invoke = run) {
  const args = commands.get(agent);
  const input = { snapshot };
  const brief = briefFor(input);
  if (!args || !brief || confirmedPrompt !== directorPrompt(snapshot))
    throw Error("Review the current direction before sending.");
  const reply = JSON.parse(await invoke(agent, args, confirmedPrompt));
  if (
    !reply ||
    typeof reply !== "object" ||
    Array.isArray(reply) ||
    "request" in reply ||
    "action" in reply
  )
    throw Error("Unexpected reply");
  // Bind the single response to this invocation locally; the model never handles rig controls.
  const proposal = preview(input, {
    ...reply,
    request: brief.request,
    ...("hold" in reply ? {} : { action: null }),
  });
  if (proposal.status === "conflict") return { hold: proposal.hold };
  return { effective: proposal.snapshot.effective, use: reply.use };
}
