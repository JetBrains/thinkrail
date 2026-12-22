import { expect, test } from "bun:test";
import { deliverScheduledSend, handleRequest } from "./handlers";

const CTX = { clientKey: "client" };

test("a scheduled send whose workspace no longer exists is reported gone, not sent", async () => {
	expect(
		await deliverScheduledSend(
			{
				id: "x",
				sessionId: "missing-session",
				workspaceId: "missing-workspace",
				text: "hello",
				sendAt: 0,
				createdAt: 0,
			},
			() => true,
		),
	).toBe("gone");
});

test("scheduling refuses a chat the host does not know", async () => {
	await expect(
		handleRequest(
			"session.schedule",
			{ sessionId: "missing-session", text: "hi", sendAt: Date.now() + 60_000 },
			CTX,
		),
	).rejects.toThrow("Unknown session");
});
