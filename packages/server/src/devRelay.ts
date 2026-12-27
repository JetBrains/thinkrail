import { findFreePort } from "@thinkrail/shared/freePort";
import { bootRelay } from "./host";

const HOST_PORTS = 4;

const first = await findFreePort(42_000 + Math.floor(Math.random() * 8_000), "127.0.0.1");
const relay = await bootRelay({
	port: 0,
	hostPorts: { first, last: first + HOST_PORTS - 1 },
	host: "127.0.0.1",
	publicHost: "127.0.0.1",
});
const { token } = relay.mintPairingToken();
console.log(JSON.stringify({ url: relay.url, token }));
