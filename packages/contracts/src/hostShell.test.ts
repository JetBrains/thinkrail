import { describe, expect, test } from "bun:test";
import {
	HOST_SHELL_PROTOCOL,
	readShellEnvelope,
	readSurfaceEnvelope,
	type SurfaceOverview,
	shellEnvelope,
	surfaceEnvelope,
} from "./hostShell";

const SHELL = "views://web";
const SURFACE = "http://127.0.0.1:41001";
const OTHER = "http://127.0.0.1:41002";

const overview: SurfaceOverview = {
	connection: "connected",
	projects: [
		{
			id: "p1",
			name: "backend",
			attention: "attention",
			workspaces: [{ id: "w1", name: "fix-login", attention: "running" }],
		},
	],
	activeProjectId: "p1",
	activeWorkspaceId: "w1",
};

describe("the shell reading a surface", () => {
	test("accepts an overview and a route from the surface's own origin", () => {
		expect(
			readSurfaceEnvelope(
				surfaceEnvelope(SURFACE, { type: "overview", overview }),
				SURFACE,
				SURFACE,
			),
		).toEqual({ type: "overview", overview });
		expect(
			readSurfaceEnvelope(
				surfaceEnvelope(SURFACE, { type: "route", route: "#/v1/projects/p1" }),
				SURFACE,
				SURFACE,
			),
		).toEqual({ type: "route", route: "#/v1/projects/p1" });
	});

	test("accepts a request to open Add server", () => {
		const message = { type: "add-server" } as const;
		expect(readSurfaceEnvelope(surfaceEnvelope(SURFACE, message), SURFACE, SURFACE)).toEqual(
			message,
		);
	});

	test("drops a message sent from another origin, or one that names another sender", () => {
		const envelope = surfaceEnvelope(SURFACE, { type: "overview", overview });
		expect(readSurfaceEnvelope(envelope, OTHER, SURFACE)).toBeNull();
		expect(
			readSurfaceEnvelope(surfaceEnvelope(OTHER, envelope.message), SURFACE, SURFACE),
		).toBeNull();
		expect(readSurfaceEnvelope(envelope, SURFACE, OTHER)).toBeNull();
	});

	test("drops another protocol, an unknown message and a malformed overview", () => {
		expect(
			readSurfaceEnvelope(
				{ protocol: "other", from: SURFACE, message: { type: "route", route: "#/v1" } },
				SURFACE,
				SURFACE,
			),
		).toBeNull();
		expect(
			readSurfaceEnvelope(
				{ protocol: HOST_SHELL_PROTOCOL, from: SURFACE, message: { type: "run" } },
				SURFACE,
				SURFACE,
			),
		).toBeNull();
		const broken = { ...overview, projects: [{ ...overview.projects[0], attention: "loud" }] };
		expect(
			readSurfaceEnvelope(
				{
					protocol: HOST_SHELL_PROTOCOL,
					from: SURFACE,
					message: { type: "overview", overview: broken },
				},
				SURFACE,
				SURFACE,
			),
		).toBeNull();
		expect(
			readSurfaceEnvelope(
				surfaceEnvelope(SURFACE, { type: "route", route: "/etc/passwd" }),
				SURFACE,
				SURFACE,
			),
		).toBeNull();
	});

	test("bounds the overview", () => {
		const projects = Array.from({ length: 501 }, (_, index) => ({
			id: `p${index}`,
			name: "p",
			attention: "none",
			workspaces: [],
		}));
		expect(
			readSurfaceEnvelope(
				{
					protocol: HOST_SHELL_PROTOCOL,
					from: SURFACE,
					message: { type: "overview", overview: { connection: "connected", projects } },
				},
				SURFACE,
				SURFACE,
			),
		).toBeNull();
	});
});

describe("a surface reading the shell", () => {
	test("accepts what the shell shows of its hosts, with both flags", () => {
		const hosts = { type: "hosts", column: true, addServer: false } as const;
		expect(readShellEnvelope(shellEnvelope(SURFACE, hosts), SHELL, SHELL, SURFACE)).toEqual(hosts);
		const broken = { protocol: HOST_SHELL_PROTOCOL, to: SURFACE, message: { type: "hosts" } };
		expect(readShellEnvelope(broken, SHELL, SHELL, SURFACE)).toBeNull();
	});

	const navigate = { type: "navigate", route: "#/v1/projects/p1/workspaces/w1" } as const;

	test("accepts a navigate from the shell addressed to this surface", () => {
		expect(readShellEnvelope(shellEnvelope(SURFACE, navigate), SHELL, SHELL, SURFACE)).toEqual(
			navigate,
		);
	});

	test("drops a message from another origin, or one addressed to another surface", () => {
		expect(readShellEnvelope(shellEnvelope(SURFACE, navigate), OTHER, SHELL, SURFACE)).toBeNull();
		expect(readShellEnvelope(shellEnvelope(OTHER, navigate), SHELL, SHELL, SURFACE)).toBeNull();
		expect(
			readShellEnvelope(
				{ ...shellEnvelope(SURFACE, navigate), protocol: "x" },
				SHELL,
				SHELL,
				SURFACE,
			),
		).toBeNull();
		expect(
			readShellEnvelope(
				shellEnvelope(SURFACE, { type: "navigate", route: "javascript:x" }),
				SHELL,
				SHELL,
				SURFACE,
			),
		).toBeNull();
	});
});
