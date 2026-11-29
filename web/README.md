# Asset Browser web page

The page `asset-browser serve` opens. Built with the kit `web` template (see AGENTS.md).

```sh
asset-browser serve --db /path/to/catalog.sqlite   # API on :4317
vp dev                                             # this page with hot reload, proxied to :4317
```

`npm run build` at the repo root builds `dist/` for the CLI to serve.
