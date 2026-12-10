# Onyx

An Obsidian plugin (desktop only) that gives a vault one durable "Alfred" agent chat, on `@earendil-works/pi-durable` and `@earendil-works/pi-ai` 1.9.0, with sign-in to any pi-ai provider. Copies Markup's Alfred.

## Commands

- `npm run typecheck`: `tsc --noEmit`.
- `npm test`: vitest unit tests in `test/` (Node fetch streaming, credential store, `AlfredChat` on `node:sqlite` with a faux model).
- `npm run build`: bundle to `build/` (`main.js`, `manifest.json`, `styles.css`). `node esbuild.config.mjs --outdir <dir> [--test]`. `--test` adds `plugin.test` (see below). Never ship a `--test` build.
- `npm run e2e [-- e2e/01-engine.mjs ...]`: builds, starts a real headless Obsidian 1.15.1, runs the scenario files in `e2e/`.

## The e2e harness

`scripts/lib/obsidian.mjs` exports `startObsidian()`. It makes a temp root with a copy of `fixtures/vault`, an isolated `XDG_CONFIG_HOME`, and its own `ONYX_HOME`. It starts Obsidian under `xvfb-run` with `--remote-debugging-port`, builds the plugin into the vault, turns restricted mode off and enables Onyx through the API (no click), and drives the renderer with `agent-browser --cdp`. `stop()` kills only the process group it started, so always call it in `finally`.

- Env: `ONYX_E2E_PORT` (default 9333; the four threads use 9333, 9334, 9335, 9336), `ONYX_E2E_ROOT` (temp root), `ONYX_E2E_SHOTS` (screenshot dir), `ONYX_E2E_KEEP=1` (keep the temp root), `ONYX_E2E_LIVE=0` (skip the live Copilot scenario), `OBSIDIAN_BIN`.
- A scenario file default-exports `async (obs, t) => {}`. `obs.eval(js)` runs an expression in the renderer and returns its JSON-able result (a promise is awaited). `obs.screenshot(name)` saves a PNG. `t.step(name, fn)` and `t.check(cond, msg)` report.
- `plugin = app.plugins.plugins.onyx`. In a `--test` build, `plugin.test` has `{ piAi, piDurable, piSchema, ctx }`, which lets a scenario register `fauxProvider` (`plugin.models.setProvider(faux.provider)`), install a test tool (`plugin.alfred.registry.install(...)`) and script replies. See `e2e/01-engine.mjs`.
- Why no `community-plugins.json`: a vault that has plugins when Obsidian opens shows a "Do you trust this vault?" dialog, and every exit reloads the window. The harness builds the plugin into the vault after launch. Restricted mode is `localStorage["enable-plugin-<vault id>"]`; `app.plugins.setEnable(true)` sets it.
- Obsidian 1.15 opens Settings in a second window, and agent-browser follows it. agent-browser never reuses tab ids, so the harness resolves names to the live window: `obs.tab("settings")` (or `"t2"`) is the open Settings window and `obs.tab("vault")` (or `"t1"`) is the vault. The runner starts every scenario on the vault window with Settings closed, and a scenario that throws counts as a failure while the next file still runs.
- Live test: `e2e/03-live-copilot.mjs` reads only the `github-copilot` entry of `~/.pi/agent/auth.json` into the temp `ONYX_HOME` and deletes it after. Never use the `anthropic` or `openai-codex` entries: a refresh rotates the token and signs the pi CLI out. Never write to `~/.pi`. Never log or commit a token.

## Rules

- **Node fetch.** Obsidian's `fetch` is blocked by CORS for Anthropic, OpenAI, ChatGPT and Copilot. `src/node-fetch.ts` is a fetch over `node:http` and `node:https` (streaming body, abort, redirects, gzip). `esbuild.config.mjs` swaps it in for bare `fetch`, `globalThis.fetch` and `window.fetch` inside the bundle (`inject` plus `define`), so pi-ai's OAuth flows and the provider SDKs use it and Obsidian's own global is untouched. Code in `src/` can call plain `fetch`. If a provider SDK caches the browser fetch some other way, extend the `define`.
- **OAuth.** `createOnyxModels` calls `registerLazyOAuthFlows()` first. Without it OAuth fails in a CJS bundle (`import.meta` is empty).
- **Credentials.** One `FileCredentialStore` (`src/engine/credentials.ts`) at `<ONYX_HOME>/credentials.json`, mode 600, atomic writes. Obsidian's `SecretStorage` has get, set and list but no delete, and is shared across plugins, so it is not used. `modify` is serialized per provider, and a callback that returns `undefined` means unchanged, not delete (Markup's fix for lost rotated tokens). Never share `~/.pi/agent/auth.json`: two apps refreshing one rotating token sign one out.
- **Storage.** `<ONYX_HOME>/vaults/<sha256 of vault base path>/alfred.sqlite` via `node:sqlite`, outside the vault so cloud sync never copies a live database. `ONYX_HOME` defaults to `~/.onyx`; tests set it. One harness per plugin, closed on unload. History is per computer.
- **Models.** One `createModels({ credentials })` per plugin, `plugin.models`, with every built-in provider except Bedrock, `google-ai-ultra` and `radius`. Do not import `@earendil-works/pi-ai/providers/all`: it reaches Bedrock.
- **Keep out of the bundle:** pi-durable `./codemode`, `./tool-search`, `./images/*`; pi-ai Bedrock; `@aws-sdk/*`; `@silvia-odwyer/photon`; quickjs. The build fails if one is imported. Check the size after adding a dependency.
- Package versions are pinned exactly (pi-durable, pi-ai, chord and pi-schema all 1.9.0).
- Desktop only: the mobile app has no Node.

## Contract for the other threads

- `src/main.ts` (tiny): `plugin.models` (shared `Models`), `plugin.credentials`, `plugin.alfred` (the chat), `plugin.settings` and `saveSettings()`. Marked places register the chat view and the settings tab.
- `src/engine/alfred.ts`: `AlfredChat`.
  - `conversation`: the pi-durable root `Conversation`. The view calls `conversation.watch(ctx)` and renders with `ConversationTranscript`; `docs["pi.live"]` has the run, the streamed partial answer, tool slots and `runFailure`. `ctx` is `BACKGROUND_CONTEXT` from `@earendil-works/chord/context`.
  - `onReopen(fn)`: fires after `deleteHistory()` made a new conversation; read `conversation` again and re-watch.
  - `send(text)`: queues behind a running answer (`whenBusy: "followUp"`); resolves once admitted, returns the `Submission`.
  - `stop()`: aborts and withdraws queued messages; the partial answer stays as an `aborted` assistant entry.
  - `retry()`: continues after a `runFailure`, no new message; `undefined` when nothing failed.
  - `setModel(ref, effort?)`, `deleteHistory()` (abort, close, delete `.sqlite`, `-wal`, `-shm`, reopen), `close()`.
  - `registry`: where extensions are installed.
- `src/engine/extensions.ts`: `createExtensions(app)` returns the extensions Alfred starts with; `main.ts` passes them to `AlfredChat.open({ extensions })`. Add new extensions there. The vault tools live in `src/engine/tools/` (`vault.ts`: list_files, search, read, write, edit, delete_note and the `current-date` and `vault-conventions` sections; `skills.ts`: the `skills` and `loaded-skills` sections and `load_skill`; `paths.ts` and `edits.ts`: the pure path and edit rules). Scenarios: `e2e/05-vault-tools.mjs`, `e2e/07-live-vault.mjs`.
- `src/settings.ts`: `defaultModel` and `defaultEffort`. The default applies to new chats only: `AlfredChat` reads it when it opens a root conversation or when a chat with no model gets its first message.
- Alfred's instructions are `ALFRED_INSTRUCTIONS` in `alfred.ts`.

## Style

TypeScript, tabs, ES modules with `.ts` import paths. Comments, tests and commit messages in plain English: short sentences, common words. Commit small and logical on local `main`. No remote; do not push.
