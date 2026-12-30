import { describe, expect, test } from "bun:test";
import type { WireModel } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import {
	billsPerToken,
	COSTLY_LEVELS,
	costLabel,
	describeAuth,
	effortShare,
	formatContext,
	formatPrice,
	groupByProvider,
	kindLabel,
	levelPosition,
	levelTone,
	litBars,
	newestFirst,
	trailingLevel,
} from "./modelPicker";

const t = currentTranslator();

const model = (overrides: Partial<WireModel> & Pick<WireModel, "id">): WireModel => ({
	name: overrides.id,
	provider: "anthropic",
	contextWindow: 200_000,
	reasoning: true,
	thinkingLevels: ["off", "low", "medium", "high"],
	...overrides,
});

describe("formatting", () => {
	test("context windows collapse to K/M", () => {
		expect(formatContext(200_000)).toBe("200K");
		expect(formatContext(1_000_000)).toBe("1M");
		expect(formatContext(1_050_000)).toBe("1.1M");
		expect(formatContext(512)).toBe("512");
	});

	test("prices keep cents below $10 and drop them above", () => {
		expect(formatPrice(2.5)).toBe("$2.5");
		expect(formatPrice(0.4)).toBe("$0.4");
		expect(formatPrice(25)).toBe("$25");
		expect(formatPrice(12.4)).toBe("$12");
	});
});

describe("costLabel / kindLabel", () => {
	test("quotes list prices only where the provider bills per token", () => {
		const cost = { input: 5, output: 25 };
		expect(costLabel(model({ id: "m", cost, auth: { kind: "api-key" } }))).toBe("$5 / $25");
		expect(costLabel(model({ id: "m", cost, auth: { kind: "env" } }))).toBe("$5 / $25");
		expect(costLabel(model({ id: "m", cost, auth: { kind: "oauth" } }))).toBeNull();
		expect(costLabel(model({ id: "m", cost, auth: { kind: "central" } }))).toBeNull();
		expect(costLabel(model({ id: "m", cost }))).toBe("$5 / $25");
		expect(costLabel(model({ id: "m" }))).toBeNull();
		expect(billsPerToken("oauth")).toBe(false);
		expect(billsPerToken(undefined)).toBe(false);
	});

	test("names what the model draws on: plan, quota, the env variable, or the key", () => {
		expect(kindLabel(t, model({ id: "m", auth: { kind: "oauth" } }))).toBe("plan");
		expect(kindLabel(t, model({ id: "m", auth: { kind: "oauth", detail: "Pro/Max" } }))).toBe(
			"Pro/Max",
		);
		expect(kindLabel(t, model({ id: "m", auth: { kind: "central" } }))).toBe("quota");
		expect(kindLabel(t, model({ id: "m", auth: { kind: "env", detail: "X_KEY" } }))).toBe("X_KEY");
		expect(kindLabel(t, model({ id: "m", auth: { kind: "api-key" } }))).toBe("API key");
		expect(kindLabel(t, model({ id: "m", auth: { kind: "other" } }))).toBeNull();
		expect(kindLabel(t, model({ id: "m" }))).toBeNull();
	});
});

describe("level tone and position", () => {
	test("tones by cost tier, not by rank: the costly tiers are hot everywhere", () => {
		expect(levelTone("off")).toBe("cool");
		expect(levelTone("low")).toBe("cool");
		expect(levelTone("medium")).toBe("accent");
		expect(levelTone("high")).toBe("accent");
		expect(levelTone("xhigh")).toBe("hot");
		expect(levelTone("max")).toBe("hot");
		expect([...COSTLY_LEVELS]).toEqual(["xhigh", "max"]);
	});

	test("positions a level along the model's own scale", () => {
		const five = ["low", "medium", "high", "xhigh", "max"] as const;
		expect(five.map((l) => levelPosition(l, five))).toEqual([0, 25, 50, 75, 100]);
		expect(levelPosition("high", ["high"])).toBe(0);
		expect(levelPosition("max", ["low", "high"])).toBe(0);
	});
});

describe("litBars", () => {
	test("scales the level's rank among reasoning levels onto the bars, with off dark", () => {
		const six = ["off", "low", "medium", "high", "xhigh", "max"] as const;
		expect(six.map((l) => litBars(l, six))).toEqual([0, 1, 2, 2, 3, 4]);
		const three = ["low", "high", "max"] as const;
		expect(three.map((l) => litBars(l, three))).toEqual([1, 3, 4]);
		expect(litBars("high", ["off"])).toBe(0);
	});
});

describe("effortShare", () => {
	test("fills the ring by the level's rank among reasoning levels, with off empty", () => {
		const four = ["off", "low", "medium", "high"] as const;
		expect(four.map((l) => effortShare(l, four))).toEqual([0, 1 / 3, 2 / 3, 1]);
		expect(effortShare("max", ["low", "max"])).toBe(1);
		expect(effortShare("high", ["off"])).toBe(0);
	});
});

describe("describeAuth", () => {
	test("spells out the kind and appends pi's detail", () => {
		expect(describeAuth(t, model({ id: "m" }))).toBeNull();
		expect(describeAuth(t, model({ id: "m", auth: { kind: "oauth" } }))).toBe("subscription");
		expect(describeAuth(t, model({ id: "m", auth: { kind: "env", detail: "X_KEY" } }))).toBe(
			"environment key · X_KEY",
		);
	});
});

describe("groupByProvider", () => {
	test("keeps the providers' catalog order and lifts the first known auth per provider", () => {
		const groups = groupByProvider(t, [
			model({ id: "a", provider: "openai" }),
			model({ id: "b", provider: "anthropic", auth: { kind: "oauth" } }),
			model({ id: "c", provider: "openai", auth: { kind: "api-key", detail: "OPENAI_API_KEY" } }),
		]);
		expect(groups.map((g) => [g.provider, g.models.map((m) => m.id), g.auth])).toEqual([
			["openai", ["a", "c"], "API key · OPENAI_API_KEY"],
			["anthropic", ["b"], "subscription"],
		]);
	});
});

describe("newestFirst", () => {
	test("orders by the name's version, newest first, ignoring dated suffixes", () => {
		const names = [
			"Claude Fable 5",
			"Claude Haiku 4.5 (latest)",
			"Claude Haiku 4.5",
			"Claude Haiku 5.5",
			"Claude Opus 4.10",
			"Claude Opus 4.8",
			"Claude Opus 5.5",
			"GPT-4o (2024-08-06)",
			"Deep Research Preview (Apr-21-2026)",
			"Claude Sonnet 5.5",
		];
		const sorted = newestFirst(names.map((name) => model({ id: name, name })));
		expect(sorted.map((m) => m.name)).toEqual([
			"Claude Haiku 5.5",
			"Claude Opus 5.5",
			"Claude Sonnet 5.5",
			"Claude Fable 5",
			"Claude Opus 4.10",
			"Claude Opus 4.8",
			"Claude Haiku 4.5 (latest)",
			"Claude Haiku 4.5",
			"GPT-4o (2024-08-06)",
			"Deep Research Preview (Apr-21-2026)",
		]);
	});

	test("skips parameter sizes such as 120b when reading the version", () => {
		const names = [
			"gpt-oss-120b",
			"Pixtral 12B",
			"Ministral 14B 3.0",
			"GPT-6.1 Sol",
			"Ministral 8B (latest)",
			"Mixtral 8x22B Instruct",
		];
		const sorted = newestFirst(names.map((name) => model({ id: name, name })));
		expect(sorted.map((m) => m.name)).toEqual([
			"GPT-6.1 Sol",
			"Ministral 14B 3.0",
			"gpt-oss-120b",
			"Pixtral 12B",
			"Ministral 8B (latest)",
			"Mixtral 8x22B Instruct",
		]);
	});

	test("equal versions and unversioned names keep catalog order, not alphabetical", () => {
		const names = ["Zeta", "Claude Sonnet 5.5", "Alpha", "Claude Opus 5.5"];
		const sorted = newestFirst(names.map((name) => model({ id: name, name })));
		expect(sorted.map((m) => m.name)).toEqual([
			"Claude Sonnet 5.5",
			"Claude Opus 5.5",
			"Zeta",
			"Alpha",
		]);
	});

	test("groupByProvider lists each group newest first", () => {
		const [group] = groupByProvider(t, [
			model({ id: "old", name: "Claude Opus 4.5" }),
			model({ id: "new", name: "Claude Opus 5.5" }),
		]);
		expect(group?.models.map((m) => m.id)).toEqual(["new", "old"]);
	});
});

describe("trailingLevel", () => {
	const opus = model({ id: "opus" });
	test("reads a trailing level the highlighted model supports", () => {
		expect(trailingLevel("opus high", opus)).toBe("high");
		expect(trailingLevel("  opus   MEDIUM ", opus)).toBe("medium");
	});
	test("ignores single words, unsupported levels, and missing models", () => {
		expect(trailingLevel("high", opus)).toBeNull();
		expect(trailingLevel("opus xhigh", opus)).toBeNull();
		expect(trailingLevel("opus max", null)).toBeNull();
		expect(trailingLevel("", opus)).toBeNull();
	});
});
