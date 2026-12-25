# Windows desktop app

Install the x64 `-setup.exe` and open **Supplydrop** from Start. WebView2 is installed if missing. The desktop app starts its own loopback server and closes it when you quit. Do not run it alongside another server using the same catalog, including one in WSL. Keep using `--server` from an existing CLI to talk to the running app; the default port is 4317.

The desktop app reads `%USERPROFILE%\.config\supplydrop\config.json` and defaults to `%USERPROFILE%\.local\share\supplydrop\catalog.sqlite`, just like the Windows CLI. Keep your existing `db` setting to open an existing catalog. Settings, catalog and previews are outside the installation and are not replaced by updates. A fresh catalog is empty. Add a folder from **Import**, or follow the [Fab setup](supplydrop-guide.md#run-on-windows). The installer includes the Fab adapter under `backend\unreal\fab-windows.mjs` in the installation folder; you can use its absolute path for `stageWorker`. Unreal and optional labeling and audio tools are not included. Semantic search runs on CPU in the installer and downloads its model on first use.

## Build locally

On Windows x64, install Node.js 24+, pnpm, Rust (MSVC target) and Visual Studio Build Tools with Desktop development with C++. Then run:

```powershell
pnpm install --frozen-lockfile
pnpm desktop:build
```

The installer is in `src-tauri/target/release/bundle/nsis/`. A local build has no update feed. The bundled CLI can also be run as `backend\node.exe backend\src\cli.js --help` from the installation folder. If startup fails, the dialog shows the backend error and log path.

## Cut a GitHub release

1. Once per repository, generate a dedicated Tauri updater key with `pnpm exec tauri signer generate -w <private-key-path>` outside the checkout. Back it up securely. Set the repository variable `TAURI_UPDATER_PUBLIC_KEY` to the public key file and the Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the private key file content and passphrase. Keep the same signing key across versions; existing installations trust that key.
2. From a clean `main` branch tracking the GitHub remote, run `pnpm release --dry-run` to preview the release, then `pnpm release` to choose and cut the next version. To select a bump directly, pass `patch`, `minor`, or `major` (for example, `pnpm release patch`). The command runs the tests first and stops before changing anything if one fails (a dry run skips them). Then it syncs the package, Tauri config, Cargo manifest, and Cargo lockfile versions, commits them, and pushes `main` and the matching `vX.Y.Z` tag. It does not publish to npm or GitHub directly.
3. The desktop workflow reuses the Rust dependencies that `desktop-cache.yml` compiles on pushes to `main`, then automatically publishes the GitHub release after uploading the signed installer and `latest.json`. Its notes list the `feat`, `perf` and `fix` commits since the last release, so word those for the people using the app. Updater signing verifies the download inside Supplydrop; it is not Windows Authenticode signing, so Windows may warn on the initial install.
4. For an update smoke test, install the previous release and keep a test catalog. Once the new release is live, use **Check for updates** at the bottom of Settings. Confirm the app offers to update, restarts into the new version, and reopens the same catalog.
