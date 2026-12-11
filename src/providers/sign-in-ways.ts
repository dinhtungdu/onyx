// Which sign-in ways a provider offers on this platform. Android has no Node, so no loopback server for a browser to
// call back to. pi-ai flows that need one are hidden there, and flows that start with a "which way?" question skip it
// and take the way that works without a server.
import type { AuthPrompt, Provider } from "@earendil-works/pi-ai";
import { isMobile } from "../platform.ts";

/** Providers whose only OAuth flow waits for a loopback callback: Sign in with ChatGPT and OpenRouter. */
const LOOPBACK_ONLY = new Set(["openai", "openrouter"]);

/** The login-method option to pick on Android, so the flow never offers the browser/loopback way. */
// Vertex's other ways read gcloud or service-account files, which Android does not have.
const MOBILE_METHOD: Record<string, string> = { anthropic: "copy_code", "openai-codex": "device_code", "google-vertex": "api-key" };

/** The provider's OAuth flow, or undefined when it cannot work on this platform. */
export function oauthFor(provider: Provider) {
	return isMobile() && LOOPBACK_ONLY.has(provider.id) ? undefined : provider.auth.oauth;
}

/** The answer to a select prompt that the user does not need to see, or undefined to ask them. */
export function autoAnswer(providerId: string, prompt: AuthPrompt): string | undefined {
	const method = isMobile() ? MOBILE_METHOD[providerId] : undefined;
	return prompt.type === "select" && prompt.options.some((option) => option.id === method) ? method : undefined;
}
