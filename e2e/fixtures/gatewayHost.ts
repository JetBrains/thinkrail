import { bootHost } from "@thinkrail/server";

const [socket = "", secretFile = "", staticDir = ""] = process.argv.slice(2);
if (!socket || !secretFile || !staticDir) {
	throw new Error("usage: gatewayHost.ts <socket> <gateway secret file> <web dist>");
}
await bootHost({
	port: 0,
	host: "127.0.0.1",
	portMode: "exact",
	staticDir,
	socket,
	gatewaySecretFile: secretFile,
	analytics: { mute: true },
});
