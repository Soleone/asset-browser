/**
 * A Cloudflare Worker that turns in-app feedback into a GitHub issue, so people can report without
 * a GitHub account. The token stays here as a secret; the app only knows this Worker's URL.
 * Deploy with `pnpm release:feedback`.
 */

export type FeedbackKind = "bug" | "idea";

export type FeedbackAttachmentType = "image/png" | "image/jpeg" | "image/webp";

export type FeedbackAttachment = {
  /** Base64-encoded image bytes, without a data: prefix. */
  data: string;
  type: FeedbackAttachmentType;
  name?: string;
};

export type FeedbackReport = {
  kind: FeedbackKind;
  title: string;
  description: string;
  /** Where it was sent from, e.g. "Supplydrop 0.9.1 for Windows". */
  source: string;
  attachments?: FeedbackAttachment[];
};

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

type Env = {
  GITHUB_TOKEN: string;
  LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  COUNTS: {
    get(key: string): Promise<string | null>;
    get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
    put(
      key: string,
      value: string | ArrayBuffer | ArrayBufferView,
      options?: { expirationTtl?: number },
    ): Promise<void>;
    delete(key: string): Promise<void>;
  };
};

type ParsedAttachment = {
  bytes: Uint8Array;
  ext: "png" | "jpg" | "webp";
  name?: string;
};

type ParsedReport = Omit<FeedbackReport, "attachments"> & {
  attachments: ParsedAttachment[];
};

const REPOSITORY = "Soleone/supplydrop";
/** Caps that the per-minute limit misses: one address sending slowly, or many addresses at once. */
const DAILY_PER_ADDRESS = 10;
const DAILY_TOTAL = 30;
const LABELS: Record<FeedbackKind, string> = { bug: "bug", idea: "enhancement" };
const EXT_BY_MIME: Record<FeedbackAttachmentType, "png" | "jpg" | "webp"> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
const MIME_BY_EXT: Record<string, FeedbackAttachmentType> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};
const IMAGE_PATH = /^\/images\/([0-9a-f-]{36})\.(png|jpg|webp)$/;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST",
  "Access-Control-Allow-Headers": "Content-Type",
};

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: CORS });
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : null;
}

function decodeBase64(value: string): Uint8Array | null {
  if (!value || value.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4) return null;
  try {
    const binary = atob(value);
    if (binary.length === 0 || binary.length > MAX_ATTACHMENT_BYTES) return null;
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function matchesType(bytes: Uint8Array, type: FeedbackAttachmentType): boolean {
  if (type === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (type === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function parseAttachments(raw: unknown): ParsedAttachment[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS) return null;
  const parsed: ParsedAttachment[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const fields = item as Record<string, unknown>;
    if (typeof fields.type !== "string" || !(fields.type in EXT_BY_MIME)) return null;
    const type = fields.type as FeedbackAttachmentType;
    if (typeof fields.data !== "string") return null;
    const bytes = decodeBase64(fields.data);
    if (!bytes || !matchesType(bytes, type)) return null;
    const name = fields.name === undefined ? undefined : (text(fields.name, 100) ?? undefined);
    parsed.push({ bytes, ext: EXT_BY_MIME[type], name });
  }
  return parsed;
}

/** Null unless every field is present and valid. */
function parseReport(body: unknown): ParsedReport | { error: string } {
  const fields = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const kind = fields.kind;
  const title = text(fields.title, 200);
  const description = text(fields.description, 10_000);
  const source = text(fields.source, 100);
  if ((kind !== "bug" && kind !== "idea") || !title || !description || !source) {
    return { error: "A title and a description are needed." };
  }
  const attachments = parseAttachments(fields.attachments);
  if (!attachments) {
    return {
      error: `Attachments must be up to ${MAX_ATTACHMENTS} PNG, JPEG or WebP images under 5 MiB each.`,
    };
  }
  return { kind, title, description, source, attachments };
}

/** Breaks @mentions, so a public report can't make the repository's account ping strangers. */
function unmention(value: string): string {
  return value.replaceAll("@", "@\u200b");
}

function altText(name: string | undefined, index: number): string {
  const clean = (name ?? "").replace(/[[\]\r\n]/g, "").trim();
  return unmention(clean || `Attachment ${index + 1}`);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const pathname = new URL(request.url).pathname;
    if (request.method === "GET") {
      const match = IMAGE_PATH.exec(pathname);
      if (!match) return new Response("Not found", { status: 404 });
      const [, id, ext] = match;
      const bytes = await env.COUNTS.get(`image:${id}.${ext}`, "arrayBuffer");
      if (!bytes) return new Response("Not found", { status: 404 });
      return new Response(bytes, {
        headers: {
          "Content-Type": MIME_BY_EXT[ext],
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (request.method !== "POST") return reply(405, { error: "Send feedback with POST." });

    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.LIMITER.limit({ key: ip })).success)
      return reply(429, { error: "Too many reports at once. Try again in a minute." });

    const report = parseReport(await request.json().catch(() => null));
    if ("error" in report) return reply(400, report);

    const day = new Date().toISOString().slice(0, 10);
    const keys = [`${day}:${ip}`, day];
    const [fromAddress, total] = await Promise.all(
      keys.map(async (key) => Number(await env.COUNTS.get(key))),
    );
    if (fromAddress >= DAILY_PER_ADDRESS || total >= DAILY_TOTAL)
      return reply(429, { error: "Too many reports today. Try again tomorrow." });

    const uploaded = await Promise.all(
      report.attachments.map(async (attachment) => {
        const filename = `${crypto.randomUUID()}.${attachment.ext}`;
        const key = `image:${filename}`;
        await env.COUNTS.put(key, attachment.bytes);
        return {
          key,
          name: attachment.name,
          url: new URL(`/images/${filename}`, request.url).toString(),
        };
      }),
    );

    const parts = [unmention(report.description)];
    if (uploaded.length > 0) {
      parts.push(
        uploaded.map(({ url, name }, index) => `![${altText(name, index)}](${url})`).join("\n\n"),
      );
    }
    parts.push(`---\nSent from ${unmention(report.source)}`);

    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/issues`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "supplydrop-feedback",
      },
      body: JSON.stringify({
        title: unmention(report.title),
        body: parts.join("\n\n"),
        labels: [LABELS[report.kind]],
      }),
    });
    if (!response.ok) {
      await Promise.all(uploaded.map(({ key }) => env.COUNTS.delete(key)));
      console.error("GitHub refused the issue", response.status, await response.text());
      return reply(502, { error: "GitHub didn't take the report. Try again later." });
    }
    // Counted only once filed, so a GitHub outage doesn't use up anyone's reports.
    await Promise.all(
      [fromAddress, total].map((count, index) =>
        env.COUNTS.put(keys[index], String(count + 1), { expirationTtl: 2 * 24 * 60 * 60 }),
      ),
    );
    const issue = (await response.json()) as { html_url: string };
    return reply(201, { url: issue.html_url });
  },
};
