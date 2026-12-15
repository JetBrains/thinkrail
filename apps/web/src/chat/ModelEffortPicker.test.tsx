import { expect, test } from "bun:test";
import type { WireModel } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelEffortPicker } from "./ModelEffortPicker";
import type { ModelPreferences } from "./useModelPreferences";

const sonnet: WireModel = {
	provider: "anthropic",
	id: "sonnet",
	name: "Sonnet",
	contextWindow: 200_000,
	reasoning: true,
	thinkingLevels: ["low", "medium", "high"],
};

const preferences: ModelPreferences = {
	supported: true,
	favorites: [],
	recents: [],
	defaultEffort: "medium",
	isFavorite: () => false,
	toggleFavorite: () => {},
	isDefault: () => false,
	setDefault: () => {},
};

function trigger(tabIndex?: number): string {
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<ModelEffortPicker
				models={[sonnet]}
				current={sonnet}
				level="high"
				onSelect={() => {}}
				onSelectLevel={() => {}}
				refreshing={false}
				onRefresh={() => {}}
				preferences={preferences}
				{...(tabIndex === undefined ? {} : { tabIndex })}
			/>
		</TooltipProvider>,
	);
	return html.match(/<button[^>]*data-testid="model-selector"[^>]*>/)?.[0] ?? "";
}

test("the composer's trigger keeps no explicit tabindex; Settings asks for a tab stop", () => {
	expect(trigger()).not.toContain("tabindex");
	expect(trigger(0)).toContain('tabindex="0"');
});

test("the bubble trigger names model and effort and fills the ring by the level's rank", () => {
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<ModelEffortPicker
				models={[sonnet]}
				current={sonnet}
				level="medium"
				onSelect={() => {}}
				onSelectLevel={() => {}}
				refreshing={false}
				onRefresh={() => {}}
				preferences={preferences}
				variant="bubble"
				testId="model-bubble"
			/>
		</TooltipProvider>,
	);
	const button = html.match(/<button[^>]*data-testid="model-bubble"[^>]*>/)?.[0] ?? "";
	expect(button).toContain('data-variant="bubble"');
	expect(button).toContain('aria-label="Sonnet · medium"');
	expect(html).toContain('stroke-dasharray="66.66666666666666 100"');
	expect(html).not.toContain('data-testid="thinking-selector"');
});

test("with no current model the bubble trigger is a labelled Select model chip", () => {
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<ModelEffortPicker
				models={[sonnet]}
				current={null}
				level="off"
				onSelect={() => {}}
				onSelectLevel={() => {}}
				refreshing={false}
				onRefresh={() => {}}
				preferences={preferences}
				variant="bubble"
				testId="model-bubble"
			/>
		</TooltipProvider>,
	);
	const button = html.match(/<button[^>]*data-testid="model-bubble"[^>]*>/)?.[0] ?? "";
	expect(button).toContain('aria-label="Select model"');
	expect(html).toContain('data-testid="effort-ring"');
	expect(html).not.toContain("stroke-dasharray");
});

test("the island bubble draws its effort on the button's frame instead of the ring", () => {
	const render = (frame?: number) =>
		renderToStaticMarkup(
			<TooltipProvider>
				<ModelEffortPicker
					models={[sonnet]}
					current={sonnet}
					level="high"
					onSelect={() => {}}
					onSelectLevel={() => {}}
					refreshing={false}
					onRefresh={() => {}}
					preferences={preferences}
					variant="bubble"
					{...(frame === undefined ? {} : { frame })}
					testId="model-bubble"
				/>
			</TooltipProvider>,
		);
	const island = render(36);
	expect(island).toContain('data-testid="effort-frame"');
	expect(island).not.toContain('data-testid="effort-ring"');
	expect(island).toContain('stroke-dasharray="100 0"');
	expect(island).toMatch(/<svg[^>]*class="[^"]*\bsize-16\b/);
	const footer = render();
	expect(footer).toContain('data-testid="effort-ring"');
	expect(footer).not.toContain('data-testid="effort-frame"');
});
