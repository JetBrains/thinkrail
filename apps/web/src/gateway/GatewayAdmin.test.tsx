import { expect, test } from "bun:test";
import type { AccessInviteSummary, GatewayState } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { GatewayRequestError, hostDestination } from "./api";
import {
	GatewayAdminView,
	type GatewayAdminViewProps,
	parseModels,
	sameBackend,
	sameOrigin,
} from "./GatewayAdmin";
import { GatewayOpenHost, gatewayErrorKey } from "./GatewayApp";

const STATE: GatewayState = {
	access: {
		hostId: "gatewayhostid000",
		fingerprint: "0000 1111 2222 3333",
		linkFingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		hostName: "team",
		publicUrls: [],
		people: [
			{ id: "p_ada", name: "Ada", createdAt: 1, role: "owner", owner: true, devices: [] },
			{ id: "p_dana", name: "Dana", createdAt: 2, role: "full", owner: false, devices: [] },
		],
		pending: [
			{
				id: "j1",
				personName: "Lev",
				deviceName: "Phone",
				role: "full",
				code: "123456",
				createdAt: 3,
				expiresAt: 4,
			},
		],
		invites: [],
		tailscale: { enabled: false, newPeople: "ask", serve: false },
	},
	hosts: [
		{ personId: "p_ada", status: "running" },
		{ personId: "p_dana", status: null, error: "SPAWNER_UNSUPPORTED" },
	],
	revoked: ["p_dana"],
	providers: [
		{
			id: "team-anthropic",
			name: "Team Anthropic",
			kind: "anthropic",
			baseUrl: "https://api.anthropic.com",
			models: [],
			createdAt: 1,
			updatedAt: 1,
		},
	],
	usage: [
		{
			personId: "p_dana",
			providerId: "team-anthropic",
			requests: 3,
			inputTokens: 12345,
			outputTokens: 678,
			cacheReadTokens: 9,
			cacheWriteTokens: 0,
			lastUsedAt: 1_700_000_000_000,
		},
	],
};

const render = (state: GatewayState, inviteLink: GatewayAdminViewProps["inviteLink"] = null) =>
	renderToStaticMarkup(
		<GatewayAdminView
			state={state}
			inviteLink={inviteLink}
			error={null}
			act={() => {}}
			invite={() => {}}
			openWorkspace={() => {}}
		/>,
	);

test("people show their host, an admin tag and revoked models; the admin person cannot be removed", () => {
	const markup = render(STATE);
	const people = markup.split('data-testid="gateway-person"').slice(1);
	expect(people).toHaveLength(2);
	const [ada = "", dana = ""] = people;
	expect(ada).toContain("Ada");
	expect(ada).toContain("Admin");
	expect(ada).toContain("Host running");
	expect(ada).not.toContain("gateway-person-remove");
	expect(dana).toContain("Host status unknown · per-person hosts need Linux with systemd");
	expect(dana).toContain("Shared models revoked");
	expect(dana).toContain("Restore shared models");
	expect(dana).toContain("gateway-person-remove");
});

test("a host an admin stopped says so, also when it still runs or cannot be asked", () => {
	const row = (status: "stopped" | "running" | null) =>
		render({ ...STATE, hosts: [{ personId: "p_ada", status, held: true }] });
	expect(row("stopped")).toContain("Host stopped until an admin starts it");
	expect(row("running")).toContain("Host running · closed until an admin starts it");
	expect(row(null)).toContain("Host status unknown · closed until an admin starts it");
});

test("a container backend that cannot run names its engine, not systemd", () => {
	const markup = render({
		...STATE,
		spawner: { kind: "container", engine: "docker", image: "thinkrail-host:1" },
	});
	expect(markup).toContain("Host status unknown · Docker is not reachable on this server");
	const switched = render({
		...STATE,
		spawner: { kind: "container", engine: "podman", image: "thinkrail-host:1" },
		hosts: [
			{
				personId: "p_ada",
				status: null,
				error: "SPAWNER_UNSUPPORTED",
				outdated: { kind: "container", engine: "docker", image: "thinkrail-host:1" },
			},
		],
	});
	expect(switched).toContain("Host status unknown · Docker is not reachable on this server");
	expect(markup).not.toContain("systemd");
});

test("a waiting join shows its code; usage shows each person's counts; a shared key is never shown", () => {
	const markup = render(STATE);
	expect(markup).toMatch(/data-testid="gateway-join-code"[^>]*>123456</);
	expect(markup).toContain("12,345");
	expect(markup).toContain("Key saved");
	expect(markup).toContain("Every built-in model");
	expect(markup).not.toContain("gateway-provider-key");
	expect(render({ ...STATE, access: { ...STATE.access, pending: [] } })).not.toContain(
		"gateway-joins",
	);
});

const LIVE_INVITE: AccessInviteSummary = {
	id: "i1",
	role: "full",
	requireApproval: true,
	createdAt: 1,
	expiresAt: 2,
};
const WITH_INVITE: GatewayState = {
	...STATE,
	access: { ...STATE.access, invites: [LIVE_INVITE] },
};

test("the invite link just created is shown read-only until it is used, and works for a day unless the admin says otherwise", () => {
	const created = { inviteId: "i1", link: "https://team.example/gateway/join#k=abc" };
	const markup = render(WITH_INVITE, created);
	expect(markup).toContain('data-testid="gateway-invite-link"');
	expect(markup).toContain("https://team.example/gateway/join#k=abc");
	expect(render(STATE, created)).not.toContain("gateway-invite-link");
	expect(markup).toMatch(
		/aria-pressed="true"[^>]*data-testid="invite-expiry-1440"|data-testid="invite-expiry-1440"[^>]*aria-pressed="true"/,
	);
});

test("model ids are split on commas and spaces; refused actions get their own words", () => {
	expect(parseModels(" gpt-4o, local-model\nother ,, ")).toEqual([
		"gpt-4o",
		"local-model",
		"other",
	]);
	expect(gatewayErrorKey(new GatewayRequestError("host-failed"))).toBe("gateway.error.hostFailed");
	expect(gatewayErrorKey(new GatewayRequestError("unreachable"))).toBe("gateway.error.unreachable");
	expect(gatewayErrorKey(new Error("x"))).toBe("gateway.error.failed");
});

test("a host origin's redirect names the port and path to open again; the link's fragment rides along", () => {
	expect(hostDestination({ search: "?port=8444&next=%2Fjoin", hash: "#k=token&fp=print" })).toEqual(
		{ port: 8444, next: "/join", fragment: "#k=token&fp=print" },
	);
	expect(hostDestination({ search: "?port=8444&next=%2F%2Fevil.example", hash: "" })).toEqual({
		port: 8444,
		fragment: "",
	});
	expect(hostDestination({ search: "?port=x", hash: "" })).toBeNull();
	expect(hostDestination({ search: "", hash: "#k=token" })).toBeNull();
});

test("the Spawner setting shows what new hosts start under, and a host still on the old one says to restart it", () => {
	expect(render(STATE)).not.toContain('data-testid="gateway-spawner"');
	const markup = render({
		...STATE,
		spawner: { kind: "container", engine: "podman", image: "ghcr.io/x/thinkrail-host:1.2.3" },
		hosts: [{ personId: "p_ada", status: "running", outdated: { kind: "os-user" } }],
	});
	expect(markup).toContain('data-testid="gateway-spawner"');
	expect(markup).toContain(
		"Each person&#x27;s host runs in a Podman container of their own, from ghcr.io/x/thinkrail-host:1.2.3.",
	);
	expect(markup).toContain('data-testid="gateway-spawner-image"');
	const [ada = ""] = markup.split('data-testid="gateway-person"').slice(1);
	expect(ada).toContain("Restart to use the new spawner");
	const users = render({
		...STATE,
		spawner: { kind: "os-user" },
		hosts: [{ personId: "p_ada", status: "running" }],
	});
	expect(users).toContain("Each person&#x27;s host runs under a Linux user of their own.");
	expect(users).not.toContain("Restart to use the new spawner");
	expect(users).not.toContain('data-testid="gateway-spawner-image"');
});

test("each person's devices are listed; one can be added or revoked, but not the first admin's last", () => {
	const device = (id: string, name: string) => ({ id, name, createdAt: 1, lastSeenAt: 2 });
	const [ada, dana] = STATE.access.people;
	const [join] = STATE.access.pending;
	if (!ada || !dana || !join) throw new Error("the fixture has both people and a join");
	const markup = render(
		{
			...WITH_INVITE,
			access: {
				...WITH_INVITE.access,
				people: [
					{ ...ada, devices: [device("d1", "Ada's Mac")] },
					{ ...dana, devices: [device("d2", "Phone"), device("d3", "Laptop")] },
				],
				pending: [{ ...join, personName: "Dana", deviceName: "Tablet", forPersonId: "p_dana" }],
			},
		},
		{ inviteId: "i1", link: "https://team.example/gateway/join#k=abc", forPersonId: "p_dana" },
	);
	expect(markup).toContain("New device: Tablet");
	const [adaRow = "", danaRow = ""] = markup.split('data-testid="gateway-person"').slice(1);
	expect(adaRow).toContain("Ada&#x27;s Mac");
	expect(adaRow).toContain("gateway-device-add");
	expect(adaRow).not.toContain("gateway-device-revoke");
	expect(adaRow).not.toContain("gateway-invite-link");
	expect(danaRow.match(/gateway-device-revoke/g)).toHaveLength(2);
	expect(markup.match(/gateway-invite-link/g)).toHaveLength(1);
	expect(danaRow.split('data-testid="gateway-invites"')[0]).toContain("gateway-invite-link");
});

test("the page that waits for a person's host shows a sized loading bar and a line of text", () => {
	const markup = renderToStaticMarkup(<GatewayOpenHost />);
	expect(markup).toContain("Starting your workspace");
	expect(markup).toContain(
		'class="flex w-full max-w-sm flex-col gap-12" data-testid="gateway-waiting"',
	);
});

test("only a change of backend moves where chats and files live", () => {
	const docker = { kind: "container", engine: "docker", image: "a" } as const;
	expect(sameBackend({ kind: "os-user" }, docker)).toBe(false);
	expect(sameBackend(docker, { kind: "os-user" })).toBe(false);
	expect(sameBackend(docker, { ...docker, engine: "podman" })).toBe(false);
	expect(sameBackend(docker, { ...docker, image: "b", network: "n" })).toBe(true);
});

test("a waiting row says when approving makes the person an admin, and not for a new device of a person", () => {
	const [join] = STATE.access.pending;
	if (!join) throw new Error("no join");
	const withJoin = (extra: Partial<typeof join>): GatewayState => ({
		...STATE,
		access: { ...STATE.access, pending: [{ ...join, ...extra }] },
	});
	expect(render(STATE)).not.toContain("Will be an admin");
	expect(render(withJoin({ role: "owner" }))).toContain("Will be an admin");
	expect(render(withJoin({ role: "owner", forPersonId: "p_dana" }))).not.toContain(
		"Will be an admin",
	);
});

test("a saved key is kept only while the provider stays at the same origin", () => {
	const saved = "https://api.anthropic.com";
	expect(sameOrigin(saved, " https://api.anthropic.com/proxy ")).toBe(true);
	expect(sameOrigin(saved, "https://api.openai.com/v1")).toBe(false);
	expect(sameOrigin(saved, "http://api.anthropic.com")).toBe(false);
	expect(sameOrigin(saved, "api.anth")).toBe(false);
});
