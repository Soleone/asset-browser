import type {
  Asset,
  Catalog,
  Character,
  Fitting,
  PickList,
  ProjectGroup,
  ProjectScan,
  Projects,
  Scene,
} from "../api";
import { generatedMesh } from "../api";
import { type ReplayRun, createReplay } from "./replay";

/** What scripts/export-showcase.mjs writes about an asset. Its files are next to the catalog. */
export type ShowcaseAsset = Pick<
  Asset,
  "pack" | "path" | "name" | "kind" | "metadata" | "facts" | "text" | "previews" | "media"
> & { rig: "ue5" | null };

/** The sample game. Its groups and labels name assets by their place in the catalog. */
export type ShowcaseProject = {
  name: string;
  groups: (Omit<ProjectGroup, "assets"> & { assets: number[] })[];
  labels: Record<string, string>;
};

const PAGE = 60;
const LISTS_KEY = "showcaseLists";

const words = (text: string) =>
  text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
// The start of a word is enough to match, so without its s a plural finds the singular too.
const singular = (word: string) => (word.length > 3 ? word.replace(/s$/, "") : word);

function matchesFilter(value: string, choice: string | null) {
  if (!choice) return true;
  return choice.startsWith("-")
    ? !choice.slice(1).split(",").includes(value)
    : choice.split(",").includes(value);
}

/** Answers the requests the demo's interface makes, without ever falling through to a server. */
export function createShowcase(
  rows: ShowcaseAsset[],
  runs: ReplayRun[],
  project: ShowcaseProject,
  base: string,
) {
  const replay = createReplay(runs);
  const assets = rows.map(({ rig, previews, media, ...row }, i) => ({
    rig,
    asset: {
      ...row,
      caption: null,
      aiTags: [],
      userTags: [],
      labels: project.labels[i]
        ? [{ project: project.name, label: project.labels[i], labeledAt: "" }]
        : [],
      analyzer: null,
      steps: {},
      previews: previews.map((file) => base + file),
      media: media.map((entry) => ({ ...entry, file: base + entry.file })),
    } as Asset,
    fields: {
      name: words(row.name),
      source: words(
        `${row.pack} ${row.kind} ${(row.metadata.generated as { prompt: string }).prompt}`,
      ),
    },
  }));
  type Entry = (typeof assets)[number];
  const title = (pack: string) => pack.slice(pack.lastIndexOf("/") + 1);

  const groups = new Map(
    project.groups.map(({ id, assets: members }) => [id, new Set(members.map((i) => assets[i]))]),
  );
  const inProject = new Set([...groups.values()].flatMap((members) => [...members]));
  const scan: ProjectScan = {
    revision: "sample",
    assets: inProject.size,
    uncataloged: 0,
    groups: project.groups.map((group) => ({ ...group, assets: group.assets.length })),
  };
  const labels = () => [
    ...new Set(assets.flatMap(({ asset }) => asset.labels.map(({ label }) => label))),
  ];

  const saved = localStorage.getItem(LISTS_KEY);
  const lists = new Map<string, { pack: string; path: string }[]>(
    saved ? JSON.parse(saved) : [["favorites", []]],
  );
  const saveLists = () => localStorage.setItem(LISTS_KEY, JSON.stringify([...lists]));
  const listed = (list: string, { pack, path }: { pack: string; path: string }) =>
    lists.get(list)?.some((entry) => entry.pack === pack && entry.path === path) ?? false;
  const pickLists = (): PickList[] =>
    [...lists].map(([list, picks]) => ({ list, assets: picks.length }));

  const find = (params: URLSearchParams) => {
    const found = assets.find(
      ({ asset }) => asset.pack === params.get("pack") && asset.path === params.get("path"),
    );
    if (!found) throw new Error("Asset not found.");
    return found;
  };

  function search(params: URLSearchParams) {
    const query = params.get("q") ?? "";
    const phrases = [...query.matchAll(/"([^"]*)"/g)]
      .map(([, phrase]) => words(phrase))
      .filter((phrase) => phrase.length);
    const terms = words(query.replace(/"[^"]*"/g, " ")).map(singular);
    const chosen = params.get("in")?.split(",");
    const list = params.get("list");
    const kindCounts: Record<string, number> = {};
    const found = (texts: string[][]) =>
      terms.every((term) => texts.some((text) => text.some((word) => word.startsWith(term)))) &&
      phrases.every((phrase) =>
        texts.some((text) => text.some((_, i) => phrase.every((word, j) => text[i + j] === word))),
      );
    const group = params.get("group");
    const matches = assets.filter((entry) => {
      const { rig, asset, fields } = entry;
      if (
        (params.get("onlyProject") && !inProject.has(entry)) ||
        (group && !groups.get(group)?.has(entry)) ||
        (params.get("labeled") && !asset.labels.length) ||
        !matchesFilter(asset.pack, params.get("pack")) ||
        (params.get("skeleton") && `${rig}-mannequin` !== params.get("skeleton")) ||
        (list && !listed(list, asset))
      )
        return false;
      kindCounts[asset.kind] = (kindCounts[asset.kind] ?? 0) + 1;
      return (
        matchesFilter(asset.kind, params.get("kind")) &&
        found(
          Object.entries(fields)
            .filter(([field]) => !chosen || chosen.includes(field))
            .map(([, text]) => text),
        )
      );
    });
    const inName = ({ fields }: Entry) => Number(query.trim() !== "" && found([fields.name]));
    const ranked = matches.sort((a, b) => inName(b) - inName(a));
    const offset = Number(params.get("offset") ?? 0);
    const end = offset + Number(params.get("limit") ?? PAGE);
    return {
      results: ranked
        .slice(offset, end)
        .map((entry) =>
          params.get("project") && inProject.has(entry)
            ? { ...entry.asset, inProject: true }
            : entry.asset,
        ),
      nextOffset: end < ranked.length ? end : null,
      kindCounts,
    };
  }

  function fitting({ rig, asset }: Entry): Fitting {
    const own = generatedMesh(asset)?.clips;
    if (own) {
      const { pack, path, previews, media } = asset;
      const shared = { pack, previews, media, kind: "animation", metadata: {}, close: false };
      return {
        rig,
        fits: Object.keys(own).map((name) => ({ ...shared, name, path: `${path}#${name}` })),
      };
    }
    const other = asset.kind === "animation" ? "skeletal-mesh" : "animation";
    const fits = rig
      ? assets.filter((entry) => entry.rig === rig && entry.asset.kind === other)
      : [];
    return { rig, fits: fits.map((entry) => ({ ...entry.asset, close: false })) };
  }

  function scene(entry: Entry, chosen: string | null): Scene {
    const file = ({ asset }: Entry, role: string) =>
      asset.media.find((media) => media.role === role)?.file ?? null;
    if (entry.asset.kind !== "animation")
      return { model: file(entry, "model"), animation: null, mesh: null, materials: {} };
    const { fits } = fitting(entry);
    const { pack, path, name } =
      fits.find((fit) => `${fit.pack}\n${fit.path}` === chosen) ?? fits[0];
    const mesh = find(new URLSearchParams({ pack, path }));
    return {
      model: file(mesh, "model"),
      animation: file(entry, "animation"),
      mesh: { pack, path, name },
      materials: {},
    };
  }

  function change(route: string, body: Record<string, unknown>) {
    if (route === "/api/drafts") return replay.act(body);
    if (route === "/api/projects/scan") return scan;
    if (route === "/api/labels") {
      const results = (body.assets as { pack: string; path: string; label: string }[]).map(
        ({ pack, path, label }) => {
          const { asset } = find(new URLSearchParams({ pack, path }));
          asset.labels = label ? [{ project: project.name, label, labeledAt: "" }] : [];
          return asset;
        },
      );
      return { labels: labels(), results };
    }
    const list = body.list as string;
    const picks = lists.get(list) ?? [];
    if (route === "/api/lists") {
      lists.set(list, picks);
      saveLists();
      return { lists: pickLists() };
    }
    if (route === "/api/picks") {
      const pack = body.pack as string;
      const paths = (body.paths ?? [body.path]) as string[];
      const others = picks.filter((pick) => pick.pack !== pack || !paths.includes(pick.path));
      const chosen = body.picked === false ? [] : paths.map((path) => ({ pack, path }));
      lists.set(list, [...others, ...chosen]);
      saveLists();
      return { added: others.length + chosen.length - picks.length, changed: true };
    }
    throw new Error(`Unavailable in the demo: ${route}`);
  }

  return (path: string, body?: unknown): unknown => {
    const [route, query] = path.split("?");
    if (body !== undefined) return change(route, body as Record<string, unknown>);
    const params = new URLSearchParams(query);
    if (route === "/api/packs")
      return {
        packs: [...new Set(assets.map(({ asset }) => asset.pack))].map((pack) => {
          const count = assets.filter(({ asset }) => asset.pack === pack).length;
          return { pack, title: title(pack), assets: count, withMedia: count };
        }),
        kinds: [...new Set(assets.map(({ asset }) => asset.kind))].sort(),
        lists: pickLists(),
        tags: [],
        labels: labels(),
        generatedRoot: "generated",
      } satisfies Catalog;
    if (route === "/api/search") return search(params);
    if (route === "/api/picks")
      return {
        lists: pickLists(),
        results: assets.flatMap(({ asset }) =>
          listed(params.get("list") ?? "", asset) ? [asset] : [],
        ),
      };
    if (route === "/api/drafts") return replay.snapshot();
    if (route === "/api/projects")
      return {
        projects: [{ name: project.name, file: "", engine: null }],
        canApply: false,
      } satisfies Projects;
    if (route === "/api/projects/scan") return { scan };
    if (route === "/api/projects/groups") {
      const entry = find(params);
      return { groups: [...groups].flatMap(([id, members]) => (members.has(entry) ? [id] : [])) };
    }
    if (route === "/api/mannequin") return { model: null };
    if (route === "/api/asset") return find(params).asset;
    if (route === "/api/links")
      return { uses: [], usedBy: [], skeleton: null, animations: [], skins: [], mesh: null };
    if (route === "/api/characters")
      return {
        characters: assets.flatMap(({ rig, asset }) => {
          const { pack, path, name, kind, previews } = asset;
          if (kind !== "skeletal-mesh" || !(rig || generatedMesh(asset)?.clips)) return [];
          const on = rig ? "mannequin" : `${pack}\n${path}`;
          return [{ pack, path, name, previews, on } satisfies Character];
        }),
      };
    if (route === "/api/fitting") return fitting(find(params));
    if (route === "/api/scene") {
      const [path, clip] = (params.get("path") ?? "").split("#");
      params.set("path", path);
      return { ...scene(find(params), params.get("mesh")), clip };
    }
    throw new Error(`Unavailable in the demo: ${route}`);
  };
}

const LIBRARY = "/library/";
let showcase: Promise<ReturnType<typeof createShowcase>> | undefined;

export async function showcaseRequest(path: string, body?: unknown) {
  showcase ??= fetch(`${LIBRARY}catalog.json`)
    .then((response) => response.json())
    .then(
      ({
        assets,
        examples,
        project,
      }: {
        assets: ShowcaseAsset[];
        examples: ReplayRun[];
        project: ShowcaseProject;
      }) => createShowcase(assets, examples, project, LIBRARY),
    );
  return (await showcase)(path, body);
}
