import { describe, expect, test } from "bun:test";
import { type RouteAccess, routeAccess } from "./routeAccess";

const access = (path: string, method = "GET") => routeAccess(new URL(`http://h${path}`), method);

describe("routeAccess", () => {
	test("leaves the static app, the health check and the wire upgrade public", () => {
		expect(access("/")).toBeNull();
		expect(access("/assets/index.js")).toBeNull();
		expect(access("/health")).toBeNull();
		expect(access("/ws")).toBeNull();
		expect(access("/access/whoami")).toBeNull();
	});

	test("reads a workspace's files, blobs and previews by the workspace in the path", () => {
		const read = (id: string): RouteAccess => ({
			access: "read",
			resources: [{ kind: "workspace", id }],
		});
		expect(access("/files/w%201/src/a.ts")).toEqual(read("w 1"));
		expect(access("/blob/w1/abc123/src/a.ts")).toEqual(read("w1"));
		expect(access("/view/w1/index.html")).toEqual(read("w1"));
		expect(access("/view/~token/w1/index.html")).toEqual(read("w1"));
	});

	test("treats a malformed workspace segment as naming nothing, so only a host grant passes", () => {
		expect(access("/files/%E0%A4%A/a")).toEqual({ access: "read", resources: [] });
	});

	test("writes an attachment into the workspace it names, or into the host's own folder", () => {
		expect(access("/attachments/a.png?workspace=w1", "PUT")).toEqual({
			access: "write",
			resources: [{ kind: "workspace", id: "w1" }],
		});
		expect(access("/attachments/a.png", "PUT")).toEqual({ access: "write", resources: [] });
	});

	test("shares fonts and extension assets with any granted reader; uploading a font changes the host", () => {
		expect(access("/fonts/a.woff2")).toEqual({ access: "read", resources: [], shared: true });
		expect(access("/fonts/a.woff2", "PUT")).toEqual({ access: "admin", resources: [] });
		expect(access("/extensions/x/1/web.js")).toEqual({
			access: "read",
			resources: [],
			shared: true,
		});
	});

	test("reads a chat image by the session in its path", () => {
		expect(access("/images/s1/abc")).toEqual({
			access: "read",
			resources: [{ kind: "session", id: "s1" }],
		});
		expect(access("/images/")).toEqual({ access: "read", resources: [] });
	});

	test("dictation over the speech socket is a host-wide write", () => {
		expect(access("/speech")).toEqual({ access: "write", resources: [] });
	});
});
