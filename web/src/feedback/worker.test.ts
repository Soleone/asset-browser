import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { pastedImages, sendFeedback } from "@/FeedbackDialog";
import worker, { MAX_ATTACHMENTS } from "./worker";

type WorkerEnv = Parameters<typeof worker.fetch>[1];

function env({
  allowed = true,
  counts = new Map<string, string>(),
  blobs = new Map<string, ArrayBuffer>(),
} = {}): WorkerEnv {
  function get(key: string): Promise<string | null>;
  function get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  async function get(key: string, type?: "arrayBuffer"): Promise<string | ArrayBuffer | null> {
    if (type === "arrayBuffer") return blobs.get(key) ?? null;
    return counts.get(key) ?? null;
  }
  return {
    GITHUB_TOKEN: "token",
    LIMITER: { limit: async () => ({ success: allowed }) },
    COUNTS: {
      get,
      put: async (key: string, value: string | ArrayBuffer | ArrayBufferView) => {
        if (typeof value === "string") {
          counts.set(key, value);
        } else {
          const bytes =
            value instanceof ArrayBuffer
              ? value
              : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
          blobs.set(key, bytes as ArrayBuffer);
        }
      },
      delete: async (key: string) => {
        counts.delete(key);
        blobs.delete(key);
      },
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

/** Minimal valid PNG header bytes. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const PNG_BASE64 = btoa(String.fromCharCode(...PNG_BYTES));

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

  test("settings.feedback: stores attached images, embeds them in the issue and serves them by URL", async () => {
    const github = filed();
    vi.stubGlobal("fetch", github);
    const blobs = new Map<string, ArrayBuffer>();

    const response = await worker.fetch(
      post({
        ...report,
        attachments: [{ data: PNG_BASE64, type: "image/png", name: "bug [1].png" }],
      }),
      env({ blobs }),
    );

    expect(response.status).toBe(201);
    const [, init] = github.mock.calls[0] as unknown as [string, RequestInit];
    const issue = JSON.parse(init.body as string);
    const match = /!\[bug 1\.png\]\((https:\/\/feedback\.test\/images\/[0-9a-f-]{36}\.png)\)/.exec(
      issue.body,
    );
    expect(match).not.toBeNull();

    const imageResponse = await worker.fetch(new Request(match![1]), env({ blobs }));
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("Content-Type")).toBe("image/png");
    expect(imageResponse.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await imageResponse.arrayBuffer())).toEqual(PNG_BYTES);

    const missing = await worker.fetch(
      new Request("https://feedback.test/images/00000000-0000-0000-0000-000000000000.png"),
      env({ blobs }),
    );
    expect(missing.status).toBe(404);
  });

  test("settings.feedback: rejects invalid or excessive image attachments", async () => {
    const github = vi.fn();
    vi.stubGlobal("fetch", github);

    const fakePng = btoa("not actually a png");
    const badMagic = await worker.fetch(
      post({ ...report, attachments: [{ data: fakePng, type: "image/png" }] }),
      env(),
    );
    expect(badMagic.status).toBe(400);

    const tooMany = await worker.fetch(
      post({
        ...report,
        attachments: Array.from({ length: MAX_ATTACHMENTS + 1 }, () => ({
          data: PNG_BASE64,
          type: "image/png",
        })),
      }),
      env(),
    );
    expect(tooMany.status).toBe(400);
    expect(github).not.toHaveBeenCalled();
  });

  test("settings.feedback: cleans up uploaded images when GitHub refuses the issue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );
    const blobs = new Map<string, ArrayBuffer>();

    const response = await worker.fetch(
      post({ ...report, attachments: [{ data: PNG_BASE64, type: "image/png" }] }),
      env({ blobs }),
    );

    expect(response.status).toBe(502);
    expect(blobs.size).toBe(0);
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

  test("settings.feedback: extracts pasted images and ignores plain-text clipboard copies", () => {
    const shot = new File([PNG_BYTES], "shot.png", { type: "image/png" });
    const imagePaste = {
      types: ["Files"],
      files: [shot],
      items: [],
    } as unknown as DataTransfer;
    expect(pastedImages(imagePaste)).toEqual([shot]);

    const itemPaste = {
      types: ["text/html"],
      files: [],
      items: [{ kind: "file", type: "image/png", getAsFile: () => shot }],
    } as unknown as DataTransfer;
    expect(pastedImages(itemPaste)).toEqual([shot]);

    const officeTextPaste = {
      types: ["text/plain", "Files"],
      files: [shot],
      items: [],
    } as unknown as DataTransfer;
    expect(pastedImages(officeTextPaste)).toEqual([]);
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
