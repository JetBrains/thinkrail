import { expect, test } from "bun:test";
import type { ShellHost, SurfaceOverview } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { Progress } from "./AddServerDialog";
import { HostTree } from "./HostTree";

const host: ShellHost = {
	hostId: "h1",
	name: "shop-server",
	kind: "link",
	status: "connected",
	address: "https://shop.example.test",
};

const overview: SurfaceOverview = {
	connection: "connected",
	activeProjectId: "p1",
	activeWorkspaceId: "w2",
	projects: [
		{
			id: "p1",
			name: "shop",
			attention: "none",
			workspaces: [
				{ id: "w1", name: "cart", attention: "none" },
				{ id: "w2", name: "styles", attention: "none" },
			],
		},
		{ id: "p2", name: "blog", attention: "none", workspaces: [] },
	],
};

const tree = () =>
	renderToStaticMarkup(
		<TooltipProvider>
			<HostTree
				hosts={[host]}
				activeHostId="h1"
				views={new Map([["h1", { overview }]])}
				onSelect={() => {}}
				onOpen={() => {}}
				onUpdate={() => {}}
				onRemove={() => {}}
			/>
		</TooltipProvider>,
	);

const buttons = (html: string, testId: string) =>
	html.split("<button").filter((tag) => tag.includes(`data-testid="${testId}"`));

test("the open project and workspace are marked for assistive technology, the others are not", () => {
	const html = tree();
	const [open, closed] = buttons(html, "host-project");
	expect(open).toContain('aria-current="true"');
	expect(open).toContain('aria-expanded="true"');
	expect(closed).not.toContain("aria-current");
	expect(closed).toContain('aria-expanded="false"');
	const [cart, styles] = buttons(html, "host-workspace");
	expect(cart).not.toContain("aria-current");
	expect(styles).toContain('aria-current="true"');
});

test("the pairing progress and its code are announced as a status", () => {
	const html = renderToStaticMarkup(
		<Progress adding={{ kind: "link", step: "pending", code: "123456" }} />,
	);
	expect(html).toContain('role="status"');
	expect(html).toContain("123456");
});
