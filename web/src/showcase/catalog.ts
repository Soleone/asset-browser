import type { Asset, Catalog, Scene } from "../api";
import seed from "./assets/catalog.json";

const files = import.meta.glob<string>("./assets/*.{glb,webp}", {
  eager: true,
  query: "?url",
  import: "default",
});

const assets = seed.assets.map(
  ({ pack, name, kind, caption, tags, file, preview, bytes, facts }) => {
    const path = `/Game/Showcase/${pack}/${name}.${name}`;
    const properties: Asset["facts"] = facts.map(([name, value]) => [name, value]);
    return {
      pack,
      path,
      name,
      kind,
      caption,
      aiTags: tags,
      userTags: [],
      labels: [],
      facts: properties,
      analyzer: null,
      metadata: {},
      previews: [files[`./assets/${preview}`]],
      media: [
        { role: kind === "texture" ? "texture" : "model", file: files[`./assets/${file}`], bytes },
      ],
      steps: {},
      text: [
        name,
        caption,
        `Example reference: ${path}`,
        `AI tags: ${tags.join(", ")}`,
        ...properties.map(([k, v]) => `${k}: ${v}`),
      ].join("\n"),
    } satisfies Asset;
  },
);
const packs: Record<string, string> = seed.packs;
const catalog: Catalog = {
  packs: Object.entries(packs).map(([pack, title]) => {
    const count = assets.filter((asset) => asset.pack === pack).length;
    return { pack, title, assets: count, withMedia: count };
  }),
  kinds: [...new Set(assets.map((asset) => asset.kind))],
  lists: [],
  tags: [],
  labels: [],
};

const words = (text: string) =>
  text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const index = assets.map((asset) => ({
  asset,
  fields: {
    name: words(asset.name),
    caption: words(asset.caption),
    tags: words(asset.aiTags.join(" ")),
    source: words(
      `${packs[asset.pack]} ${asset.path} ${asset.kind} ${asset.facts.flat().join(" ")}`,
    ),
  },
}));

function matchesFilter(value: string, choice: string | null) {
  if (!choice) return true;
  return choice.startsWith("-")
    ? !choice.slice(1).split(",").includes(value)
    : choice.split(",").includes(value);
}

function search(params: URLSearchParams) {
  const query = params.get("q") ?? "";
  const phrases = [...query.matchAll(/"([^"]*)"/g)]
    .map(([, phrase]) => words(phrase))
    .filter((phrase) => phrase.length);
  const terms = words(query.replace(/"[^"]*"/g, " "));
  const chosen = params.get("in")?.split(",");
  const kindCounts: Record<string, number> | undefined =
    params.get("coverage") === "1" ? {} : undefined;
  const results = index.flatMap(({ asset, fields }) => {
    if (
      !matchesFilter(asset.pack, params.get("pack")) ||
      params.get("skeleton") ||
      params.has("tag")
    )
      return [];
    if (kindCounts) kindCounts[asset.kind] = (kindCounts[asset.kind] ?? 0) + 1;
    if (!matchesFilter(asset.kind, params.get("kind"))) return [];
    if (!query.trim()) return [asset];
    if (!phrases.length && !terms.length) return [];
    const text = Object.entries(fields)
      .filter(([field]) => !chosen || chosen.includes(field))
      .map(([, tokens]) => tokens);
    if (
      !terms.every((term) => text.some((tokens) => tokens.some((word) => word.startsWith(term)))) ||
      !phrases.every((phrase) =>
        text.some((tokens) =>
          tokens.some((_, i) => phrase.every((word, j) => tokens[i + j] === word)),
        ),
      )
    )
      return [];
    return [{ ...asset, match: "direct" as const }];
  });
  return { results, nextOffset: null, ...(kindCounts && { kindCounts }) };
}

/** The static build answers only the read operations its UI exposes, without ever falling through to fetch. */
export function showcaseRequest(path: string, body?: unknown): unknown {
  const [route, query] = path.split("?");
  if (body !== undefined) throw new Error("The showcase catalog is read-only.");
  const params = new URLSearchParams(query);
  if (route === "/api/packs") return catalog;
  if (route === "/api/search") return search(params);
  if (route === "/api/mannequin") return { model: null };
  if (route === "/api/fitting") return { rig: null, fits: [] };
  if (route === "/api/asset" || route === "/api/links" || route === "/api/scene") {
    const asset = assets.find(
      (row) => row.pack === params.get("pack") && row.path === params.get("path"),
    );
    if (!asset) throw new Error("Example asset not found.");
    if (route === "/api/asset") return asset;
    if (route === "/api/links")
      return { uses: [], usedBy: [], skeleton: null, animations: [], mesh: null };
    return {
      model: asset.media.find(({ role }) => role === "model")?.file ?? null,
      animation: null,
      mesh: null,
      materials: {},
    } satisfies Scene;
  }
  throw new Error(`Unavailable in the showcase: ${route}`);
}
