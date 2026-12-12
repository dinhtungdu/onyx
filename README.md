# Onyx Agent

An Obsidian plugin that gives your vault one ongoing AI chat, called Onyx. It works on desktop and on Android.

Onyx can list, search, read, write and edit the notes in your vault. It can also search the web, read links, and clip a web page into a new note. You pick the AI provider and the model. Sign in with a provider account or paste an API key.

Attach photos, text files and PDFs with the paperclip (or paste an image), and ask about the open note: Onyx gets its path and reads it itself. Images need a model with image support.

On desktop, answers appear word by word. On Android they do too for Anthropic, OpenRouter, Google, Groq, xAI, DeepSeek and the GitHub Copilot models that use its chat route. For other providers (OpenAI, ChatGPT, Mistral and the rest of Copilot's models) the answer arrives whole, and Stop only stops waiting for it.

## Your data

- **Each device keeps its own chat.** The chat history lives in Obsidian's app storage on that device, not in your vault. Vault sync does not copy it. Clearing Obsidian's app data erases it.
- **Messages go to your AI provider.** Everything you send, the replies, and the contents of any note Onyx reads or searches are sent over the network to the provider you choose (for example Anthropic, OpenAI, GitHub Copilot or OpenRouter). Onyx has no server of its own, no analytics and no ads.
- **Web tools use the network.** When Onyx searches the web, the search words go to [Exa](https://exa.ai)'s free search service, or to DuckDuckGo if Exa fails. No account or key is needed. When Onyx reads a link or clips a page, your device requests that page from its site. The page text is then sent to your AI provider like any other message. Clipping only ever makes a new note and never replaces one.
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

BRAT installs the latest GitHub release and keeps it updated.

## Build and test

You need Node 24 or newer.

```sh
npm ci
npm run typecheck
npm test
npm run build      # writes main.js, manifest.json and styles.css to build/
```

`npm run e2e` runs the plugin in a real headless Obsidian. It needs Obsidian, `xvfb-run` and `agent-browser`. Set `ONYX_E2E_MOBILE=1` to run the Android path on desktop. See `AGENTS.md` for details.

To release, set the version in `manifest.json` and `versions.json`, commit, then push a tag with exactly that version (no `v`). The release workflow builds the plugin and attaches the three files.

## Credits

The `deep_research` tool follows [dzhng/deep-research](https://github.com/dzhng/deep-research) (MIT, by David Zhang). Its license is in `licenses/deep-research.txt`.

## License

MIT
