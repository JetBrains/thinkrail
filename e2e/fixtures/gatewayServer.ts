import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGateway, type GatewayOptions, gatewayClaimUrl } from "@thinkrail/server";

type Spawner = GatewayOptions["spawner"];

const PRINCIPAL_HEADER = "x-thinkrail-gateway-principal";
const [root = "", staticDir = ""] = process.argv.slice(2);
if (!root || !staticDir) throw new Error("usage: gatewayServer.ts <state dir> <web dist>");

/** The person a gateway-signed principal names (its second field); the gateway's own tests check the MAC. */
function signedPerson(header: string | null): string {
	const encoded = header?.split(".")[1] ?? "";
	return Buffer.from(encoded, "base64url").toString("utf8");
}

/** Stand-in hosts for the OS-user spawner: one tiny page per person on a unix socket of its own. */
function pageHosts(): Spawner {
	const hosts = new Map<string, { stop: () => void; path: string }>();
	return {
		kind: "e2e-pages",
		async ensure(spec) {
			const running = hosts.get(spec.personId);
			if (running) return { socketPath: running.path };
			const { name } = JSON.parse(readFileSync(spec.gatewaySecretFile, "utf8")) as { name: string };
			const path = join(root, `host-${hosts.size}.sock`);
			const server = Bun.serve({
				unix: path,
				fetch(req) {
					const as = signedPerson(req.headers.get(PRINCIPAL_HEADER));
					return new Response(
						`<!doctype html><title>host</title><p data-testid="e2e-person-host">${name}'s host, opened by ${as === spec.personId ? "its owner" : "someone else"}</p>`,
						{ headers: { "content-type": "text/html" } },
					);
				},
			});
			hosts.set(spec.personId, { stop: () => server.stop(true), path });
			return { socketPath: path };
		},
		async stop(personId) {
			hosts.get(personId)?.stop();
			hosts.delete(personId);
		},
		async status(personId) {
			return hosts.has(personId) ? "running" : "stopped";
		},
	};
}

const gateway = await createGateway({
	port: 0,
	hostname: "127.0.0.1",
	llmPort: 0,
	dir: join(root, "gateway"),
	staticDir,
	spawner: pageHosts(),
});
const origin = `http://127.0.0.1:${gateway.port}`;
const claim = gateway.claimToken;
console.log(
	JSON.stringify({
		origin,
		claimUrl: claim ? gatewayClaimUrl(origin, claim.token, gateway.linkFingerprint) : null,
	}),
);
process.on("SIGTERM", () => {
	gateway.stop();
	process.exit(0);
});
