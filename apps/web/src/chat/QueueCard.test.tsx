import { expect, test } from "bun:test";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { QueueCard } from "./QueueCard";

const render = (held: boolean) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<QueueCard
				queue={{ steering: ["now"], followUp: ["later"] }}
				held={held}
				onEdit={() => {}}
				onRemove={() => {}}
			/>
		</TooltipProvider>,
	);

const disabledActions = (html: string) =>
	html
		.match(/<button[^>]*data-testid="queue-item-(edit|remove)"[^>]*>/g)
		?.filter((tag) => /\sdisabled=""/.test(tag)).length;

test("a queue nobody here may change shows its text without Edit or Remove", () => {
	const html = renderToStaticMarkup(
		<TooltipProvider>
			<QueueCard queue={{ steering: ["now"], followUp: ["later"] }} />
		</TooltipProvider>,
	);
	expect(html).toContain("now");
	expect(html).toContain("later");
	expect(html).not.toContain("<button");
});

test("a held queue keeps its rows but disables their position-addressed actions", () => {
	const held = render(true);
	expect(held).toContain('data-held="true"');
	expect(held.match(/data-testid="queue-item"/g)).toHaveLength(2);
	expect(disabledActions(held)).toBe(4);
	const current = render(false);
	expect(current).not.toContain("data-held");
	expect(disabledActions(current)).toBe(0);
});
