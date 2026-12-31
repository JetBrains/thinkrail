import { existsSync } from "node:fs";
import { createServer } from "node:net";

const closeMarker = process.argv[2];
if (!closeMarker) throw new Error("Port server close-marker path is required");
const server = createServer((socket) => {
	socket.on("error", () => {});
	socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nPORT_OK\n");
});
server.listen(0, "127.0.0.1", () => {
	const address = server.address();
	if (address && typeof address === "object")
		console.log(`PORT_READY http://localhost:${address.port}/`);
});
const watch = setInterval(() => {
	if (!existsSync(closeMarker)) return;
	clearInterval(watch);
	server.close();
	console.log("PORT_CLOSED");
}, 250);
setInterval(() => {}, 1_000);
