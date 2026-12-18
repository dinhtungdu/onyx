# Onyx Agent

An Obsidian plugin that gives your vault one ongoing AI chat, called Onyx. It works on desktop and on Android.

![Three phone screens: Onyx knows the open note, edits a note and ticks a task, and answers with links to your notes](docs/screenshots/chat.png)

![Three phone screens: a deep research run in progress, the finished run with an Open note button, and the saved report in reading view with citations and a Sources list](docs/screenshots/research.png)

Onyx can list, search, read, write and edit the notes in your vault. It can also rename and move notes (links update), open a note, show a note's properties, tags, links and backlinks, find notes by tag, and run Obsidian commands. It can search the web, read links, and clip a web page into a new note. Start a message with "Deep research:", or tap the telescope, and Onyx plans searches, reads up to 24 pages in about 5 minutes, and saves a cited report as a new note in `Research/`. It never replaces a note. Onyx also loads skills from `.agents/skills` and `.pi/skills` in your vault. You pick the AI provider and the model. Sign in with a provider account or paste an API key.

Attach photos, text files and PDFs with the paperclip (or paste an image), and ask about the open note: Onyx gets its path and reads it itself. Images need a model with image support.

On desktop, answers appear word by word. On Android they do too for Anthropic, OpenRouter, Google, Groq, xAI, DeepSeek and the GitHub Copilot models that use its chat route. For other providers (OpenAI, ChatGPT, Mistral and the rest of Copilot's models) the answer arrives whole, and Stop only stops waiting for it. Deep research ends at once on Stop and saves nothing.

## Screens

![Three phone screens: the provider list with GitHub Copilot connected, the sign-in code on the phone, and a connected provider's page](docs/screenshots/setup.png)

![Three phone screens in dark mode: a photo and the open note in the message box, a web search answer with a link, and a finished deep research card](docs/screenshots/dark.png)

These pictures show a demo vault and a scripted model, not a real provider. `npm run screenshots` takes them again.

## Your data

- **Each device keeps its own chat.** The chat history lives in Obsidian's app storage on that device, not in your vault. Vault sync does not copy it. Clearing Obsidian's app data erases it.
- **Messages go to your AI provider.** Everything you send, the replies, and the contents of any note Onyx reads or searches are sent over the network to the provider you choose (for example Anthropic, OpenAI, GitHub Copilot or OpenRouter). Onyx has no server of its own, no analytics and no ads.
- **Web tools use the network.** When Onyx searches the web, the search words go to [Exa](https://exa.ai)'s free search service, or to DuckDuckGo if Exa fails. No account or key is needed. When Onyx reads a link or clips a page, your device requests that page from its site. The page text is then sent to your AI provider like any other message. Clipping only ever makes a new note and never replaces one. Deep research does the same for up to 24 pages, so their text goes to your provider too.
- **Sign-in stays on the device.** Tokens and API keys are saved in Obsidian's local storage for this vault on this device.

## Sign-in

Open Settings, then Onyx Agent, and pick a provider.

| Way | Desktop | Android |
| --- | --- | --- |
| API key (any provider) | Yes | Yes |
| Anthropic account | Yes | Yes (paste a code) |
| ChatGPT account (Codex) | Yes | Yes (device code) |
| GitHub Copilot and other device-code providers | Yes | Yes |
| Sign in with ChatGPT (browser) | Yes | No, use an API key |
| OpenRouter account (browser) | Yes | No, use an API key |

Android cannot run the small local server that a browser sign-in needs, so those two ways are hidden there.

## Install

Onyx Agent is not in the Obsidian community plugin list. Install it with [BRAT](https://github.com/TfTHacker/obsidian42-brat):

1. Install and enable BRAT from Community plugins.
2. Run "BRAT: Add a beta plugin for testing".
3. Enter `dinhtungdu/onyx`.
4. Enable Onyx Agent in Community plugins.

BRAT installs the latest GitHub release and keeps it updated. Onyx needs Obsidian 1.11.4 or newer.

## Build and test

You need Node 22.19 or newer (the AI libraries Onyx uses ask for it, and `package.json` says so). CI builds with Node 24.

```sh
npm ci
npm run typecheck
npm test
npm run build      # writes main.js, manifest.json and styles.css to build/
```

`npm run e2e` runs the plugin in a real headless Obsidian. It needs Obsidian, `xvfb-run` and `agent-browser`. Set `ONYX_E2E_MOBILE=1` to run the Android path on desktop. See `AGENTS.md` for details.

`npm run screenshots` takes the phone pictures in `docs/screenshots/` from a demo vault, with the same tools as e2e plus ImageMagick (`convert`).

To release, set the new version in `package.json` and `package-lock.json` (`npm version 0.2.9 --no-git-tag-version` does both), and in `manifest.json` and `versions.json`. Commit, then push a tag with exactly that version (no `v`). The release workflow builds the plugin, checks that the tag matches `manifest.json`, and attaches the three files.

## Credits

The `deep_research` tool follows [dzhng/deep-research](https://github.com/dzhng/deep-research) (MIT, by David Zhang). Its license is in `licenses/deep-research.txt`.

## License

MIT
