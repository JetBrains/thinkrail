import { expect, test } from "bun:test";
import type { ShellHost, SurfaceOverview } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { newPersonName, Progress } from "./AddServerDialog";
import { StatusCard } from "./HostShell";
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

test("Add server asks for a name for every link that makes a new person, with the name the link proposes", () => {
	const at = "https://team.example.test";
	expect(newPersonName(` ${at}/claim#k=t&fp=f `)).toBe("");
	expect(newPersonName(`${at}/join#k=t&fp=f`)).toBe("");
	expect(newPersonName(`${at}/join#k=t&fp=f&name=Pat+Doe`)).toBe("Pat Doe");
	expect(newPersonName(`${at}/join#k=t&fp=f&device=1`)).toBeNull();
	for (const other of ["", "not a link", `${at}/join`, `${at}/other#k=t`]) {
		expect(newPersonName(other)).toBeNull();
	}
});

test("the pairing progress and its code are announced as a status", () => {
	const html = renderToStaticMarkup(
		<Progress adding={{ kind: "link", step: "pending", code: "123456" }} />,
	);
	expect(html).toContain('role="status"');
	expect(html).toContain("123456");
});

const outdated: ShellHost = {
	...host,
	status: "needs-update",
	mismatch: {
		host: { version: "0.4.0", protocolVersion: 1 },
		client: { version: "0.5.0", protocolVersion: 2 },
		update: "host",
	},
};
const card = (shown: ShellHost) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<StatusCard host={shown} onUpdate={() => {}} />
		</TooltipProvider>,
	);

test("an update says that agents stop before it starts, and that it runs while it does", () => {
	expect(card(outdated)).toContain("Agents and terminals running there stop.");
	const running = card({ ...outdated, status: "connecting", updating: true });
	expect(running).toContain("Updating shop-server…");
	expect(running).not.toContain("Agents and terminals running there stop.");
});

test("an installed release that needs a person names the command and offers to check again", () => {
	const manual = card({ ...outdated, updateOutcome: "restart" });
	expect(manual).toContain(">thinkrail serve</code>");
	expect(manual).toContain("Check again");
	const port = card({ ...outdated, updateOutcome: "restart-port" });
	expect(port).toContain("sudo setcap");
	expect(port).toContain("Check again");
	const checking = card({
		...outdated,
		status: "connecting",
		updating: true,
		updateOutcome: "restart",
	});
	expect(checking).toContain("Connecting to shop-server…");
	expect(checking).not.toContain("Updating shop-server…");
	const failed = card({ ...outdated, updateOutcome: "failed" });
	expect(failed).not.toContain("<code");
	expect(failed).toContain("Update host");
});

test("the port repair leaves the program and the restart to the person: by hand and as a service differ", () => {
	const { document } = parseHTML(card({ ...outdated, updateOutcome: "restart-port" }));
	const text = (testId: string) =>
		document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
	expect(text("host-restart-command")).toBe(
		'sudo setcap cap_net_bind_service=+ep "/path/to/thinkrail"',
	);
	expect(text("host-restart-by-hand")).toContain("command -v thinkrail");
	expect(text("host-restart-by-hand")).not.toContain("systemctl");
	expect(text("host-restart-service")).toContain("systemctl --user cat thinkrail");
	expect(text("host-restart-service")).toContain("systemctl --user restart thinkrail");
	expect(card({ ...outdated, updateOutcome: "restart" })).not.toContain("host-restart-service");
});
