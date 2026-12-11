# Onyx

An Obsidian plugin for desktop and Android that gives a vault one durable agent chat, called Onyx, on `@earendil-works/pi-durable` and `@earendil-works/pi-ai` 1.9.0, with sign-in to any pi-ai provider. Copies Markup's chat.

## Commands

- `npm run typecheck`: `tsc --noEmit`.
- `npm test`: vitest unit tests in `test/` (Node fetch streaming, `requestUrl` fetch, credential store, `OnyxChat` on `fake-indexeddb` with a faux model).
- `npm run build`: bundle to `build/` (`main.js`, `manifest.json`, `styles.css`). `node esbuild.config.mjs --outdir <dir> [--test]`. `--test` adds `plugin.test` (see below). Never ship a `--test` build.
- `npm run e2e [-- e2e/01-engine.mjs ...]`: builds, starts a real headless Obsidian 1.15.1, runs the scenario files in `e2e/`.
- `ONYX_E2E_MOBILE=1 npm run e2e -- e2e/00-mobile-guard.mjs e2e/01-engine.mjs e2e/02-fetch.mjs`: the same, in mobile mode (below).

## The e2e harness

`scripts/lib/obsidian.mjs` exports `startObsidian()`. It makes a temp root with a copy of `fixtures/vault`, and an isolated `XDG_CONFIG_HOME`. It starts Obsidian under `xvfb-run` with `--remote-debugging-port`, builds the plugin into the vault, turns restricted mode off and enables Onyx through the API (no click), and drives the renderer with `agent-browser --cdp`. `stop()` kills only the process group it started, so always call it in `finally`.

- Env: `ONYX_E2E_PORT` (default 9333; the four threads use 9333, 9334, 9335, 9336), `ONYX_E2E_ROOT` (temp root), `ONYX_E2E_SHOTS` (screenshot dir), `ONYX_E2E_KEEP=1` (keep the temp root), `ONYX_E2E_LIVE=0` (skip the live Copilot scenarios), `ONYX_E2E_MOBILE=1` (mobile mode), `OBSIDIAN_BIN`.
- A scenario file default-exports `async (obs, t) => {}`. `obs.eval(js)` runs an expression in the renderer and returns its JSON-able result (a promise is awaited). `obs.screenshot(name)` saves a PNG. `t.step(name, fn)` and `t.check(cond, msg)` report.
- `plugin = app.plugins.getPlugin("onyx-agent")`. In a `--test` build, `plugin.test` has `{ piAi, piDurable, piSchema, ctx, requireNode }`, which lets a scenario register `fauxProvider` (`plugin.models.setProvider(faux.provider)`), install a test tool (`plugin.chat.registry.install(...)`) and script replies. See `e2e/01-engine.mjs`.
- Why no `community-plugins.json`: a vault that has plugins when Obsidian opens shows a "Do you trust this vault?" dialog, and every exit reloads the window. The harness builds the plugin into the vault after launch. Restricted mode is `localStorage["enable-plugin-<vault id>"]`; `app.plugins.setEnable(true)` sets it.
- Obsidian 1.15 opens Settings in a second window, and agent-browser follows it. agent-browser never reuses tab ids, so the harness resolves names to the live window: `obs.tab("settings")` (or `"t2"`) is the open Settings window and `obs.tab("vault")` (or `"t1"`) is the vault. The runner starts every scenario on the vault window with Settings closed, and a scenario that throws counts as a failure while the next file still runs.
- Live test: `e2e/03-live-copilot.mjs` reads only the `github-copilot` entry of `~/.pi/agent/auth.json`, writes it only to the test vault's local storage (`app.saveLocalStorage("onyx-credentials", ...)`) and removes it after. Never use the `anthropic` or `openai-codex` entries: a refresh rotates the token and signs the pi CLI out. Never write to `~/.pi`. Never log or commit a token.

## Mobile mode (the stand-in for Android)

This runner has no Android emulator, so `ONYX_E2E_MOBILE=1` (or `startObsidian({ mobile: true })`) runs the same desktop Obsidian with `app.emulateMobile(true)`. `Platform.isMobile` is then true, so `src/platform.ts` `isMobile()` sends the plugin down its Android path: `requestUrl` for requests, no Electron, no Node. The window reloads once; the harness waits for it. `obs.tab()` does nothing in mobile mode: Settings opens in the same window.

How the Node block works. Obsidian runs a plugin's `main.js` as a function of `(require, module, exports)` (`loadPlugin` in `app.js`). Under mobile emulation that `require` does not load Node packages: it shows a notice, calls `console.error(new Error('[onyx] Attempting to load NodeJS package: "<name>"'))` and returns `null`. The harness hooks `console.error` before the plugin loads and records each name in `window.__nodeLoads`. `obs.nodeLoads()` reads it, and `scripts/e2e.mjs` fails a scenario that leaves the list non-empty, and `startObsidian` fails when loading the plugin asked for one. It also sets `window.process` and `window.Buffer` to `undefined`, as on Android's WebView, so code that checks `typeof process` takes its browser path.

`e2e/00-mobile-guard.mjs` proves the block reaches plugin code: `plugin.test.requireNode` is the plugin's own `require`, and in mobile mode loading `node:os`, `fs` and `electron` through it is refused and recorded. A planted `import "node:os"` at the top of `src/main.ts` fails every mobile run with "the plugin tried to load Node packages: node:os".

Mobile mode sets the page to 390x844 (`ONYX_E2E_VIEWPORT=WxH` changes it), so Obsidian shows its phone layout (`is-phone`: drawers, floating navbar). Onyx opens in the right drawer there. The ~60 px grey strip beside a drawer is Obsidian's own: the drawer is 84vw wide and the rest is the dimmed workspace. A drawer hides the view header, so the chat has its own menu bar (`.onyx-chat-bar`, shown by CSS only inside `.workspace-drawer`). On a phone Enter adds a newline and the Send button sends. `e2e/06-chat.mjs` adapts to mobile mode: replies arrive whole after a delay, and every state is a full-window screenshot.

Mobile mode cannot show: real WebView memory and timing, the Android file system and keyboard, and whether a provider's plain `fetch` streams there. A real phone is the last check.

## Rules

- **Fetch.** Obsidian's `fetch` is blocked by CORS for Anthropic, OpenAI, ChatGPT and Copilot. `esbuild.config.mjs` swaps `src/fetch.ts` `platformFetch` in for bare `fetch`, `globalThis.fetch` and `window.fetch` inside the bundle (`inject` plus `define`), so pi-ai's OAuth flows and the provider SDKs use it and Obsidian's own global is untouched. Code in `src/` can call plain `fetch`. If a provider SDK caches the browser fetch some other way, extend the `define`. `platformFetch` picks at run time, in `isMobile()`: desktop uses `src/node-fetch.ts` (over `node:http` and `node:https`: streaming body, abort, redirects, gzip), loaded on first use; Android uses `src/request-url-fetch.ts` (over `requestUrl` with `throw: false`: the whole body at once, real status and headers, rejects when the signal aborts, but the request itself cannot be cancelled). So answers stream on desktop and arrive whole on Android.
- **OAuth.** `createOnyxModels` calls `registerLazyOAuthFlows()` first. Without it OAuth fails in a CJS bundle (`import.meta` is empty).
- **Credentials.** One `LocalCredentialStore` (`src/engine/credentials.ts`) in Obsidian's per-vault local storage (`app.loadLocalStorage("onyx-credentials")` and `saveLocalStorage`), so it is per device and per vault, and works on Android. A read and a write are one synchronous step, so two providers never overwrite each other. Sign-in is once per vault. The device id for ChatGPT sign-in is made with `crypto.randomUUID()` and kept in the same place (`src/providers/device-id.ts`). Obsidian's `SecretStorage` has get, set and list but no delete, and is shared across plugins, so it is not used. `modify` is serialized per provider, and a callback that returns `undefined` means unchanged, not delete (Markup's fix for lost rotated tokens). Never share `~/.pi/agent/auth.json`: two apps refreshing one rotating token sign one out.
- **Storage.** pi-durable `IndexedDbStorage`, one database per vault named `onyx-chat-<app.appId>` (every vault on a desktop shares one IndexedDB origin, and `appId` is Obsidian's stable per-vault id). It is the app's own data, outside the vault, so cloud sync never copies it. `main.ts` calls `navigator.storage.persist()` once. `deleteHistory()` closes the harness, deletes the database and reopens. One harness per plugin, closed on unload. History is per device. Clearing Obsidian's app data erases it. Nothing lives in `~/.onyx` any more.
- **Models.** One `createModels({ credentials, authContext })` per plugin (on mobile the auth context never checks files, which would load Node), `plugin.models`, with every built-in provider except Bedrock, `google-ai-ultra` and `radius`. Do not import `@earendil-works/pi-ai/providers/all`: it reaches Bedrock.
- **Keep out of the bundle:** pi-durable `./codemode`, `./tool-search`, `./images/*`; pi-ai Bedrock; `@aws-sdk/*`; `@silvia-odwyer/photon`; quickjs. The build fails if one is imported. Check the size after adding a dependency.
- Package versions are pinned exactly (pi-durable, pi-ai, chord and pi-schema all 1.9.0).
- **Sign-in on Android** (`src/providers/sign-in-ways.ts`). No Node means no loopback server, so on mobile: Anthropic skips the "which way?" question and takes copy-code (paste the code), Codex takes its device code, Copilot and the other device-code flows are unchanged, and the flows that need a loopback server (ChatGPT, OpenRouter) are hidden, so only the API key is left. `esbuild.config.mjs` rewrites pi-ai's `callback-server.js` so `node:http` loads when a server starts, not when the flow file loads. Pages open with `window.open`, the device code copies with `navigator.clipboard`. PKCE already uses Web Crypto. Desktop is unchanged.
- **No Node at load time.** Android has neither Node nor Electron, and `manifest.json` has `isDesktopOnly: false`. Every `node:*` and `electron` use in `src/` loads lazily, on the desktop path only (`import()` inside the function, or `require` inside it). pi-ai's OAuth modules (`node:http`, `node:crypto`) load only when that flow runs; its `env-api-keys.js` loads `node:fs`, `node:os` and `node:path` at load only when `process.versions.node` exists. Mobile mode finds any slip. The vault tools (`src/engine/tools/`) use `app.vault` and `vault.adapter` on both platforms. Only the symlink checks (`VaultAccess.check` and `isSymlink`) use Node, on desktop; on mobile they do nothing.

## Contract for the other threads

- `src/main.ts` (tiny): `plugin.models` (shared `Models`), `plugin.credentials`, `plugin.chat` (the chat), `plugin.settings` and `saveSettings()`. Marked places register the chat view and the settings tab.
- `src/engine/onyx-chat.ts`: `OnyxChat`.
  - `conversation`: the pi-durable root `Conversation`. The view calls `conversation.watch(ctx)` and renders with `ConversationTranscript`; `docs["pi.live"]` has the run, the streamed partial answer, tool slots and `runFailure`. `ctx` is `BACKGROUND_CONTEXT` from `@earendil-works/chord/context`.
  - `onReopen(fn)`: fires after `deleteHistory()` made a new conversation; read `conversation` again and re-watch.
  - `send(text)`: queues behind a running answer (`whenBusy: "followUp"`); resolves once admitted, returns the `Submission`.
  - `stop()`: aborts and withdraws queued messages; the partial answer stays as an `aborted` assistant entry.
  - `retry()`: continues after a `runFailure`, no new message; `undefined` when nothing failed.
  - `setModel(ref, effort?)`, `deleteHistory()` (abort, close, delete the IndexedDB database, reopen), `close()`.
  - `registry`: where extensions are installed.
- `src/engine/extensions.ts`: `createExtensions(app)` returns the extensions Onyx starts with; `main.ts` passes them to `OnyxChat.open({ extensions })`. Add new extensions there. The vault tools live in `src/engine/tools/` (`vault.ts`: list_files, search, read, write, edit, delete_note and the `current-date` and `vault-conventions` sections; `skills.ts`: the `skills` and `loaded-skills` sections and `load_skill`; `paths.ts` and `edits.ts`: the pure path and edit rules). Scenarios: `e2e/05-vault-tools.mjs`, `e2e/07-live-vault.mjs`. The web tools (`web.ts`: `web_search`, `fetch_content` with `save_as`; `web-search.ts`: Exa's free search, then DuckDuckGo, no key) use plain `fetch` and `htmlToMarkdown`, so they work on Android. Scenario: `e2e/09-web.mjs` (uses the public internet).
- `src/settings.ts`: `defaultModel` and `defaultEffort`. The default applies to new chats only: `OnyxChat` reads it when it opens a root conversation or when a chat with no model gets its first message.
- Onyx's instructions are `ONYX_INSTRUCTIONS` in `onyx-chat.ts`.

## Style

TypeScript, tabs, ES modules with `.ts` import paths. Comments, tests and commit messages in plain English: short sentences, common words. Commit small and logical on local `main`. Commit locally, the coordinator pushes.
