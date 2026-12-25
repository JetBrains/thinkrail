import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_PRINCIPAL_HEADER } from "@thinkrail/contracts";
import { createRequestGuard, forwardedRequest } from "../host";
import { newGatewaySecret } from "../people";
import type { ReachedHost } from "./hosts";
import { proxyHttp, SocketRelay } from "./proxy";

const root = mkdtempSync(join(tmpdir(), "trpx-"));
const socketPath = join(root, "host.sock");
const guard = createRequestGuard({ bindHost: "127.0.0.1", allowedHosts: ["team.example"] });
const received: Headers[] = [];
const personHost = Bun.serve({
	unix: socketPath,
	fetch(req) {
		received.push(req.headers);
		return new Response(guard(req.headers, true)?.code ?? "accepted");
	},
});
afterAll(() => {
	personHost.stop(true);
	rmSync(root, { recursive: true, force: true });
});

const host: ReachedHost = {
	socketPath,
	link: { personId: "p_ada", name: "Ada", secret: newGatewaySecret() },
	modelOrigin: null,
};

/** What a reverse proxy that rewrites `Host` hands the gateway. */
const behindProxy = (method: string) => {
	const req = new Request("http://127.0.0.1:8443/x", {
		method,
		headers: {
			Host: "127.0.0.1:8443",
			"X-Forwarded-Host": "team.example:8443",
			"X-Forwarded-Proto": "https",
			Origin: "https://team.example:8443",
		},
		...(method === "POST" ? { body: "{}" } : {}),
	});
	return { req, url: forwardedRequest(req, "127.0.0.1", true).url };
};

test("behind a proxy that rewrites Host, a person's host gets the public name on requests and sockets", async () => {
	const { req, url } = behindProxy("POST");
	expect(await (await proxyHttp(req, url, host, "p_ada")).text()).toBe("accepted");
	expect(received.at(-1)?.get("host")).toBe("team.example:8443");

	const upgrade = behindProxy("GET");
	const relayed = new SocketRelay(() => {}).data(upgrade.req, upgrade.url, host, {
		personId: "p_ada",
	});
	expect(relayed.headers.get("host")).toBe("team.example:8443");
	expect(relayed.headers.get("origin")).toBe("https://team.example:8443");
	expect(guard(relayed.headers, true)).toBeNull();
});

test("a request forwarded for nobody carries no principal, not even one the browser sent", async () => {
	const req = new Request("http://team.example/view/~t/w/a.css", {
		headers: { [GATEWAY_PRINCIPAL_HEADER]: "v1.forged" },
	});
	await proxyHttp(req, new URL(req.url), host, null);
	expect(received.at(-1)?.has(GATEWAY_PRINCIPAL_HEADER)).toBe(false);
});
