import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rememberScheduleDeletion, withScheduleStore } from "../persistence";
import {
	listScheduledSends,
	scheduleSend,
	sendScheduledNow,
	startScheduledSends,
	stopScheduledSends,
	unscheduleSend,
} from "./index";

let dir: string;
let original: string | undefined;
const delivered: string[] = [];
const host = {
	notify: () => {},
	deliver: async ({ id }: { id: string }) => {
		delivered.push(id);
		return "sent" as const;
	},
};
const input = {
	sessionId: "s",
	workspaceId: "w",
	text: "",
	operationId: "op",
	images: [{ type: "image" as const, data: "aGk=", mimeType: "image/png" }],
	sendAt: Date.now() + 60000,
};

beforeEach(() => {
	original = process.env.THINKRAIL_DATA_DIR;
	dir = mkdtempSync(join(tmpdir(), "schedule-store-"));
	process.env.THINKRAIL_DATA_DIR = dir;
	delivered.length = 0;
});
afterEach(async () => {
	await stopScheduledSends();
	if (original === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = original;
	rmSync(dir, { recursive: true, force: true });
});

test("a retry reuses the operation, including after delivery", async () => {
	startScheduledSends(host);
	const { id } = scheduleSend(input);
	expect(scheduleSend(input).id).toBe(id);
	expect(listScheduledSends("s")).toHaveLength(1);
	await sendScheduledNow("s", id);
	expect(delivered).toEqual([id]);
	expect(() => scheduleSend(input)).toThrow("already completed");
});

test("a lost edit reply can be read again after restart without rescheduling the image", async () => {
	startScheduledSends(host);
	const { id } = scheduleSend(input);
	expect(() => unscheduleSend("s", id, 3)).toThrow("composer limit");
	expect(listScheduledSends("s")[0]?.editing).toBeUndefined();
	expect(unscheduleSend("s", id, 4).removed?.images).toEqual(input.images);
	await stopScheduledSends();
	startScheduledSends({ ...host, now: () => input.sendAt + 100 });
	expect(listScheduledSends("s")[0]?.editing).toBe(true);
	expect(unscheduleSend("s", id, 4).removed?.images).toEqual(input.images);
	unscheduleSend("s", id);
	expect(listScheduledSends("s")).toEqual([]);
	expect(delivered).toEqual([]);
});

test("legacy images migrate separately and committed deletion markers apply on restart", async () => {
	writeFileSync(
		join(dir, "scheduled-sends.json"),
		JSON.stringify({
			version: 1,
			scheduled: [{ ...input, id: "old", createdAt: 0, failure: "missed" }],
		}),
	);
	startScheduledSends(host);
	withScheduleStore((store) => {
		const row = store.records[0];
		if (!row) throw new Error("missing migrated row");
		expect(row.images).toBeUndefined();
		expect(store.images(row)).toEqual(input.images);
	});
	await stopScheduledSends();
	rememberScheduleDeletion({ workspaceId: "w" });
	startScheduledSends(host);
	expect(listScheduledSends("s")).toEqual([]);
});

test("another host can cancel or claim before local dispatch", async () => {
	startScheduledSends(host);
	const { id } = scheduleSend(input);
	const second = scheduleSend({ ...input, operationId: "second" });
	withScheduleStore((store) => {
		store.records = store.records
			.filter((r) => r.id !== id)
			.map((r) => ({ ...r, claim: process.ppid }));
	});
	await sendScheduledNow("s", id);
	await sendScheduledNow("s", second.id);
	expect(delivered).toEqual([]);
});
