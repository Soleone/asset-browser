import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { sendFeedback } from "@/FeedbackDialog";
import worker from "./worker";

function env({ allowed = true, counts = new Map<string, string>() } = {}) {
  return {
    GITHUB_TOKEN: "token",
    LIMITER: { limit: async () => ({ success: allowed }) },
    COUNTS: {
      get: async (key: string) => counts.get(key) ?? null,
      put: async (key: string, value: string) => void counts.set(key, value),
    },
  };
}

function post(body: unknown, ip = "203.0.113.5"): Request {
  return new Request("https://feedback.test", {
    method: "POST",
    headers: { "CF-Connecting-IP": ip },
    body: JSON.stringify(body),
  });
}

function filed() {
  return vi.fn(async () =>
    Response.json({ html_url: "https://github.com/Soleone/supplydrop/issues/9" }, { status: 201 }),
  );
}

const report = {
  kind: "bug" as const,
  title: "Import is slow",
  description: "Takes a second, cc @someone",
  source: "Supplydrop 0.9.1 for Windows",
};

afterEach(() => vi.unstubAllGlobals());

describe("feedback worker", () => {
  test("settings.feedback: opens a labeled GitHub issue and returns its link", async () => {
    const github = filed();
    vi.stubGlobal("fetch", github);

    const response = await worker.fetch(post(report), env());

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      url: "https://github.com/Soleone/supplydrop/issues/9",
    });
    const [url, init] = github.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/Soleone/supplydrop/issues");
    const issue = JSON.parse(init.body as string);
    expect(issue.labels).toEqual(["bug"]);
    expect(issue.body).toContain("cc @\u200bsomeone");
    expect(issue.body).toContain("Sent from Supplydrop 0.9.1 for Windows");
  });

  test("settings.feedback: refuses a report without a title", async () => {
    const github = vi.fn();
    vi.stubGlobal("fetch", github);

    const response = await worker.fetch(post({ ...report, title: " " }), env());

    expect(response.status).toBe(400);
    expect(github).not.toHaveBeenCalled();
  });

  test("settings.feedback: stops an address after ten reports a day, and everyone after thirty", async () => {
    vi.stubGlobal("fetch", filed());
    const counts = new Map<string, string>();
    for (let sent = 0; sent < 10; sent++)
      expect((await worker.fetch(post(report), env({ counts }))).status).toBe(201);

    expect((await worker.fetch(post(report), env({ counts }))).status).toBe(429);
    for (let sent = 0; sent < 10; sent++)
      await worker.fetch(post(report, `198.51.100.${sent}`), env({ counts }));
    for (let sent = 0; sent < 10; sent++)
      await worker.fetch(post(report, `192.0.2.${sent}`), env({ counts }));
    expect((await worker.fetch(post(report, "192.0.2.200"), env({ counts }))).status).toBe(429);
  });

  test("settings.feedback: refuses an address that sends too fast", async () => {
    const response = await worker.fetch(post(report), env({ allowed: false }));

    expect(response.status).toBe(429);
  });

  test("settings.feedback: client sends the report and surfaces server or network errors", async () => {
    const calls: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        calls.push(JSON.parse(init?.body as string));
        if (calls.length === 1)
          return Response.json({ error: "GitHub didn't take the report." }, { status: 502 });
        if (calls.length === 2) throw new TypeError("offline");
        return Response.json(
          { url: "https://github.com/Soleone/supplydrop/issues/7" },
          { status: 201 },
        );
      }),
    );

    const idea = {
      kind: "idea" as const,
      title: "Group by pack",
      description: "In the Browse view",
      source: "Supplydrop 0.9.1",
    };
    await expect(sendFeedback(idea)).rejects.toThrow("GitHub didn't take the report.");
    await expect(sendFeedback(idea)).rejects.toThrow(
      "Supplydrop couldn't reach the internet. Your report is still here; try again.",
    );
    await expect(sendFeedback(idea)).resolves.toBe(
      "https://github.com/Soleone/supplydrop/issues/7",
    );
    expect(calls[2]).toEqual(idea);
  });
});
