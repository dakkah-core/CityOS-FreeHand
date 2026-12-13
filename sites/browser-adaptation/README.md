# Freehand Sites browser adaptation

This folder adds a Sites-compatible browser workspace beside the original Freehand application. It is additive: the upstream Python CLI, native Bash agent, desktop app, TUI, ACP/MCP services, and provider integrations at the repository root are retained unchanged.

Sites Workers cannot host the original Python runtime, native process shell, or desktop services. This edition therefore provides a browser-safe coding agent with a virtual Bash filesystem, local file import/edit/export, an `esbuild-wasm` JavaScript/TypeScript build, a sandboxed preview, and a CityOS WebAssembly JSON ABI bridge. It does not claim feature parity with native Freehand.

## Configure for a private Site

1. Copy `.openai/hosting.json.example` to `.openai/hosting.json` and set the Site project ID. Keep the real manifest private.
2. Set `OPENAI_API_KEY` as a private Site secret. Never put it in this repository, a browser bundle, or a `.env` file.
3. If using the `cityos builtin` command, place the matching CityOS compiler binary at `public/vendor/cityos/engineering_compiler_remote.wasm` in the private Site source checkout. This public fork intentionally excludes that compiler and all CityOS graph selections/captures.
4. Publish from the private Site's bound source repository. The existing private Freehand Workspace Site keeps its current audience.

The built-in command verifies the configured compiler's SHA-256 before execution. The private deployment currently uses the tested historical compiler digest documented in its private source. A graph selection must match that compiler; source-closure success is reported in the result and does not grant operational admission.

## Build and test

```sh
npm ci
npm test
npm run build
node scripts/validate-artifact.mjs
```

The engine tests exercise the bounded Bash interpreter, IndexedDB-independent workspace behavior, CityOS worker ABI when the private compiler asset is supplied, and the esbuild WebAssembly bundle path. For a matching compiler/selection/app fixture kept outside this public repository, run:

```sh
node scripts/cityos-integration.mjs /path/to/matching-selection.json /path/to/generated-app.html /path/to/matching-cityos.wasm
```

The integration fixture must remain private. It is not included in this repository.

## Sites limits

The browser shell has no host filesystem, native process launching, device-file access, network commands, Python, SQLite, Docker, Cargo, or arbitrary package installation. Its filesystem persists in the current browser's IndexedDB and can be exported as a ZIP. The AI conversation sends its prompts and included workspace context to the configured OpenAI model endpoint. The preview iframe blocks network access.
