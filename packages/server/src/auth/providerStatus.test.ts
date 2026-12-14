import { describe, expect, test } from "bun:test";
import type { JbcentralInstall } from "@thinkrail/contracts";
import {
	buildProviderReport,
	type ProviderStatusSources,
	statusProviderIds,
} from "./providerStatus";

const INSTALL: JbcentralInstall = {
	platform: "linux",
	shell: "bash",
	command: "curl -fsSL https://example/install.sh | bash",
};

function sources(overrides: Partial<ProviderStatusSources> = {}): ProviderStatusSources {
	return {
		modelProviderIds: new Set(),
		availableProviders: new Set(),
		centralProviders: new Set(),
		credentialProviders: [],
		oauthProviders: [],
		credentialType: () => undefined,
		providerAuth: () => ({}),
		apiKeyLogin: () => true,
		displayName: (id) => id,
		hasAuth: () => false,
		jbcentral: { state: "absent" },
		jbcentralInstall: INSTALL,
		warnings: { anthropicExtraUsage: true },
		...overrides,
	};
}

test("custom servers saved after the runtime started join the status allowlist, opaque ids never do", () => {
	expect(
		statusProviderIds(
			new Set(["anthropic", "openai"]),
			new Set(["anthropic", "custom-central"]),
			["anthropic", "openai", "custom-gw-1a2b3c", "custom-central", "central-test"],
			new Set(),
		),
	).toEqual(["anthropic", "openai", "custom-gw-1a2b3c"]);
});

test("user extension providers join the status allowlist, Central wins on overlap", () => {
	expect(
		statusProviderIds(
			new Set(["anthropic"]),
			new Set(["central-x"]),
			["anthropic", "central-x", "custom-gw-1a2b3c"],
			new Set(["vertex-ext", "central-x"]),
		),
	).toEqual(["anthropic", "vertex-ext", "custom-gw-1a2b3c"]);
});

test("hidden providers never appear in status ids, even when registered by a user extension", () => {
	expect(
		statusProviderIds(
			new Set(["anthropic", "google-ai-ultra"]),
			new Set(),
			["anthropic", "google-ai-ultra"],
			new Set(["vertex-ext", "google-ai-ultra"]),
		),
	).toEqual(["anthropic", "vertex-ext"]);
});

describe("buildProviderReport", () => {
	test("empty runtime carries the closed Central state and install plan", () => {
		expect(buildProviderReport(sources())).toEqual({
			providers: [],
			jbcentral: { state: "absent" },
			jbcentralInstall: INSTALL,
			warnings: { anthropicExtraUsage: true },
		});
	});

	test("Central lifecycle flows through without model or endpoint inference", () => {
		const jbcentral = { state: "configuring" as const, action: "connect" as const };
		expect(buildProviderReport(sources({ jbcentral })).jbcentral).toEqual(jbcentral);
	});

	test("stored credentials map to oauth/api-key kinds and remain removable", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["anthropic", "openai"]),
				availableProviders: new Set(["anthropic", "openai"]),
				credentialProviders: ["anthropic", "openai"],
				credentialType: (id) => (id === "anthropic" ? "oauth" : "api_key"),
				providerAuth: () => ({ source: "stored" }),
				hasAuth: () => true,
			}),
		);
		expect(
			report.providers.map((provider) => [provider.id, provider.kind, provider.canLogout]),
		).toEqual([
			["anthropic", "oauth", true],
			["openai", "api-key", true],
		]);
	});

	test("Central attribution overrides provider auth detail without changing ordinary rows", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["anthropic", "fallback"]),
				availableProviders: new Set(["anthropic", "fallback"]),
				centralProviders: new Set(["anthropic"]),
				credentialProviders: ["fallback"],
				credentialType: (id) => (id === "fallback" ? "api_key" : undefined),
				providerAuth: (id) =>
					id === "anthropic"
						? { source: "environment", label: "ANTHROPIC_API_KEY" }
						: { source: "fallback" },
			}),
		);
		expect(report.providers).toEqual([
			{
				id: "anthropic",
				name: "anthropic",
				configured: true,
				kind: "central",
				canApiKey: true,
			},
			{
				id: "fallback",
				name: "fallback",
				configured: true,
				kind: "api-key",
				canApiKey: true,
				canLogout: true,
			},
		]);
	});

	test("an unconfigured Central id remains unconfigured", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["central-only"]),
				centralProviders: new Set(["central-only"]),
			}),
		);
		expect(report.providers).toEqual([
			{ id: "central-only", name: "central-only", configured: false, canApiKey: true },
		]);
	});

	test("environment and models.json sources remain generic provider auth", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["custom", "groq"]),
				availableProviders: new Set(["custom", "groq"]),
				providerAuth: (id) =>
					id === "groq"
						? { source: "environment", label: "GROQ_API_KEY" }
						: { source: "models_json_key" },
			}),
		);
		expect(report.providers).toEqual([
			{
				id: "custom",
				name: "custom",
				configured: true,
				kind: "api-key",
				detail: "models.json",
				canApiKey: true,
			},
			{
				id: "groq",
				name: "groq",
				configured: true,
				kind: "env",
				detail: "GROQ_API_KEY",
				canApiKey: true,
			},
		]);
	});

	test("a model-less stored credential remains visible without inventing login support", () => {
		const report = buildProviderReport(
			sources({
				credentialProviders: ["mystery"],
				credentialType: () => "api_key",
				providerAuth: () => ({ source: "stored" }),
				hasAuth: (id) => id === "mystery",
				apiKeyLogin: () => false,
			}),
		);
		expect(report.providers).toEqual([
			{ id: "mystery", name: "mystery", configured: true, kind: "api-key", canLogout: true },
		]);
	});

	test("OAuth-only providers appear under their own login ids and labels", () => {
		const report = buildProviderReport(
			sources({
				oauthProviders: [
					{ id: "openai-codex", name: "ChatGPT Subscription" },
					{ id: "github-copilot", name: "GitHub Copilot" },
				],
				apiKeyLogin: () => false,
			}),
		);
		expect(report.providers).toEqual([
			{
				id: "openai-codex",
				name: "ChatGPT Subscription",
				configured: false,
				canOAuth: true,
			},
			{
				id: "github-copilot",
				name: "GitHub Copilot",
				configured: false,
				canOAuth: true,
			},
		]);
	});

	test("pi-owned API-key capability supports multi-prompt providers", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["amazon-bedrock", "google-vertex", "azure-openai-responses"]),
			}),
		);
		expect(
			Object.fromEntries(report.providers.map((provider) => [provider.id, provider.canApiKey])),
		).toEqual({
			"amazon-bedrock": true,
			"azure-openai-responses": true,
			"google-vertex": true,
		});
	});

	test("configured providers sort first and alphabetically within each group", () => {
		const report = buildProviderReport(
			sources({
				modelProviderIds: new Set(["zai", "anthropic", "google", "openai"]),
				availableProviders: new Set(["zai", "openai"]),
				providerAuth: () => ({ source: "models_json_key" }),
			}),
		);
		expect(report.providers.map((provider) => provider.id)).toEqual([
			"openai",
			"zai",
			"anthropic",
			"google",
		]);
	});
});
