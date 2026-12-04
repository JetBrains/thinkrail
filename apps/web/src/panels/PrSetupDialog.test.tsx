import { expect, test } from "bun:test";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { DescriptionBox } from "./PrSetupDialog";

const body = "# Ship the compare hand-off\n\n修复到期日漂移并补回归测试。\n";

function render(boxBody: string): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<DescriptionBox body={boxBody} />
		</TooltipProvider>,
	);
}

test("the omitted description stays on screen when the clipboard cannot take it", () => {
	const markup = render(body);
	expect(markup).toContain('data-testid="open-pr-omitted-body"');
	expect(markup).toContain("readOnly");
	expect(markup).toContain("修复到期日漂移并补回归测试。");
	expect(markup).toContain('data-testid="open-pr-omitted-body-copy"');
});

test("the copy button starts out unannounced, never claiming a copy that has not happened", () => {
	const markup = render(body);
	expect(markup).toContain("Copy description");
	expect(markup).not.toContain("Copied");
});
