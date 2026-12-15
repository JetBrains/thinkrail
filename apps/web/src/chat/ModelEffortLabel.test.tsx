import { expect, test } from "bun:test";
import type { WireModel } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { type ChatActions, ChatActionsContext } from "./ChatActions";
import { EffortFrame, effortFrameStart, parseModelRef, RunModelLabel } from "./ModelEffortLabel";

const sonnet: WireModel = {
	provider: "anthropic",
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	contextWindow: 200_000,
	reasoning: true,
	thinkingLevels: ["off", "low", "medium", "high"],
};

test("parseModelRef splits on the first slash so ids may carry their own", () => {
	expect(parseModelRef("anthropic/claude-sonnet-4-5")).toEqual({
		provider: "anthropic",
		id: "claude-sonnet-4-5",
	});
	expect(parseModelRef("openrouter/anthropic/claude")).toEqual({
		provider: "openrouter",
		id: "anthropic/claude",
	});
	expect(parseModelRef("bare")).toBeNull();
	expect(parseModelRef("/id")).toBeNull();
	expect(parseModelRef("provider/")).toBeNull();
});

test("a run label shows the catalog name and effort, keeping the raw reference in its title", () => {
	const actions = { findModel: () => sonnet } as unknown as ChatActions;
	const html = renderToStaticMarkup(
		<ChatActionsContext.Provider value={actions}>
			<RunModelLabel model="anthropic/claude-sonnet-4-5" thinkingLevel="high" />
		</ChatActionsContext.Provider>,
	);
	expect(html).toContain(">Claude Sonnet 4.5<");
	expect(html).toContain('title="anthropic/claude-sonnet-4-5"');
	expect(html).toContain('data-level="high"');
	expect(html).toContain(">high<");
	expect(html).not.toContain("thinking-selector");
	expect(html).toContain("rounded-xs bg-current");
});

test("an uncatalogued run reads as its raw reference, without a level when none was reported, and nothing without a model", () => {
	const raw = renderToStaticMarkup(<RunModelLabel model="acme/custom-7b" thinkingLevel="off" />);
	expect(raw).toContain(">acme/custom-7b<");
	expect(raw).toContain(">off<");
	expect(raw).not.toContain("rounded-xs bg-current");
	expect(
		renderToStaticMarkup(<RunModelLabel model="acme/custom-7b" thinkingLevel={undefined} />),
	).not.toContain("data-level");
	expect(renderToStaticMarkup(<RunModelLabel model={undefined} thinkingLevel={undefined} />)).toBe(
		"",
	);
});

const ladder = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function frame(level: (typeof ladder)[number] | undefined, levels: readonly string[] = ladder) {
	const html = renderToStaticMarkup(
		<EffortFrame level={level} levels={levels as typeof ladder} size={36} />,
	);
	const dash = /stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(html);
	return {
		html,
		dash: dash ? [Number(dash[1]), Number(dash[2])] : null,
		tone: /class="(stroke-[a-z-]+)"/.exec(html)?.[1] ?? null,
	};
}

test("the effort frame fills the button's contour by the level's rank, max closing it whole", () => {
	expect(frame("off").html).toBe("");
	expect(frame(undefined).html).toBe("");
	expect(frame("minimal")).toMatchObject({ tone: "stroke-feedback-info" });
	expect(frame("medium")).toMatchObject({ dash: [50, 50], tone: "stroke-primary" });
	expect(frame("xhigh").tone).toBe("stroke-feedback-warning");
	expect(frame("max")).toMatchObject({ dash: [100, 0], tone: "stroke-feedback-warning" });
	expect(frame("xhigh", ["low", "medium", "high", "xhigh"]).dash).toEqual([100, 0]);
	for (const level of ladder.slice(1)) {
		expect(frame(level).html).toContain(`stroke-dashoffset="-${effortFrameStart(36)}"`);
	}
});

test("the frame's band starts at the top centre of whichever square it rings", () => {
	const start = (side: number) => {
		const straight = side - 2 * 5;
		return (straight / 2 / (4 * straight + 2 * Math.PI * 5)) * 100;
	};
	expect(effortFrameStart(36)).toBeCloseTo(start(34), 6);
	expect(effortFrameStart(24)).toBeCloseTo(start(22), 6);
	expect(effortFrameStart(24)).toBeLessThan(effortFrameStart(36));
});
