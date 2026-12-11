// One `Models` collection for the whole plugin. Every built-in provider except Bedrock, whose AWS SDK stays out of
// the bundle. Settings reads providers, logins and model lists from `plugin.models`.
import { createModels, type CredentialStore, type MutableModels } from "@earendil-works/pi-ai";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import { antLingProvider } from "@earendil-works/pi-ai/providers/ant-ling";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { azureProvider } from "@earendil-works/pi-ai/providers/azure";
import { basetenProvider } from "@earendil-works/pi-ai/providers/baseten";
import { cerebrasProvider } from "@earendil-works/pi-ai/providers/cerebras";
import { cloudflareAIGatewayProvider } from "@earendil-works/pi-ai/providers/cloudflare-ai-gateway";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { fireworksProvider } from "@earendil-works/pi-ai/providers/fireworks";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { googleVertexProvider } from "@earendil-works/pi-ai/providers/google-vertex";
import { groqProvider } from "@earendil-works/pi-ai/providers/groq";
import { huggingfaceProvider } from "@earendil-works/pi-ai/providers/huggingface";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { metaProvider } from "@earendil-works/pi-ai/providers/meta";
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax";
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn";
import { nvidiaProvider } from "@earendil-works/pi-ai/providers/nvidia";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { qwenTokenPlanProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan";
import { qwenTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-cn";
import { qwenTokenPlanIndividualProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-individual";
import { qwenTokenPlanIndividualCnProvider } from "@earendil-works/pi-ai/providers/qwen-token-plan-individual-cn";
import { togetherProvider } from "@earendil-works/pi-ai/providers/together";
import { typesafeProvider } from "@earendil-works/pi-ai/providers/typesafe";
import { vercelAIGatewayProvider } from "@earendil-works/pi-ai/providers/vercel-ai-gateway";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { xiaomiProvider } from "@earendil-works/pi-ai/providers/xiaomi";
import { xiaomiTokenPlanAmsProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-ams";
import { xiaomiTokenPlanCnProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-cn";
import { xiaomiTokenPlanSgpProvider } from "@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp";
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai";
import { zaiCodingCnProvider } from "@earendil-works/pi-ai/providers/zai-coding-cn";
import { isMobile } from "../platform.ts";

/**
 * pi-ai's `builtinProviders()` minus Bedrock, and minus `google-ai-ultra` and `radius`, which need an app-owned
 * client or endpoint. Importing `providers/all` would reach Bedrock, so the list is spelled out here.
 */
function providers() {
	return [
		antLingProvider(), anthropicProvider(), azureProvider(), basetenProvider(), cerebrasProvider(),
		cloudflareAIGatewayProvider(), cloudflareWorkersAIProvider(), deepseekProvider(), fireworksProvider(),
		githubCopilotProvider(), googleProvider(), googleVertexProvider(), groqProvider(), huggingfaceProvider(),
		kimiCodingProvider(), metaProvider(), minimaxProvider(), minimaxCnProvider(), mistralProvider(),
		moonshotaiProvider(), moonshotaiCnProvider(), nvidiaProvider(), openaiProvider(), openaiCodexProvider(),
		opencodeProvider(), opencodeGoProvider(), openrouterProvider(), qwenTokenPlanProvider(),
		qwenTokenPlanCnProvider(), qwenTokenPlanIndividualProvider(), qwenTokenPlanIndividualCnProvider(),
		togetherProvider(), typesafeProvider(), vercelAIGatewayProvider(), xaiProvider(), xiaomiProvider(),
		xiaomiTokenPlanAmsProvider(), xiaomiTokenPlanCnProvider(), xiaomiTokenPlanSgpProvider(), zaiProvider(),
		zaiCodingCnProvider(),
	];
}

export function createOnyxModels(credentials: CredentialStore): MutableModels {
	// Without this, OAuth flows are loaded through a runtime URL import that a CJS bundle can't resolve.
	registerLazyOAuthFlows();
	// pi-ai's default auth context checks files (Vertex's gcloud login) through Node. Android has no Node and no such files.
	const authContext = isMobile() ? { env: async () => undefined, fileExists: async () => false } : undefined;
	const models = createModels({ credentials, authContext, identity: { attribution: { name: "Onyx", url: "https://github.com/dinhtungdu/onyx" } } });
	for (const provider of providers()) models.setProvider(provider);
	return models;
}
