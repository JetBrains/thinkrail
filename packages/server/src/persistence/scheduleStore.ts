import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
	closeSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ImageContent } from "@thinkrail/contracts";
import { dataDir, loadScheduledSends, type PersistedScheduledSend } from "./persistence";

export type ScheduleDeletion = { sessionId: string } | { workspaceId: string };

export function rememberScheduleDeletion(deletion: ScheduleDeletion): void {
	const dir = join(dataDir(), "schedule-deletions");
	mkdirSync(dir, { recursive: true });
	const target = join(dir, randomUUID());
	writeFileSync(`${target}.pending`, JSON.stringify(deletion), { mode: 0o600, flush: true });
	renameSync(`${target}.pending`, target);
}

export interface ScheduleTransaction {
	records: PersistedScheduledSend[];
	images: (record: PersistedScheduledSend) => ImageContent[] | undefined;
	retired: (id: string) => boolean;
}

/** Take the write lock before reading. No async work or agent calls inside the transaction. */
export function withScheduleStore<T>(change: (store: ScheduleTransaction) => T): T {
	const dir = dataDir();
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "scheduled-sends.sqlite");
	closeSync(openSync(file, "a", 0o600));
	const db = new Database(file);
	try {
		db.exec("PRAGMA busy_timeout=1000");
		const journal = join(dir, "schedule-deletions");
		const applied: string[] = [];
		const result = db
			.transaction(() => {
				db.exec(`CREATE TABLE IF NOT EXISTS sends (id TEXT PRIMARY KEY, metadata TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS retired (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)`);
				const write = (record: PersistedScheduledSend) => {
					const { images, ...metadata } = record;
					if (images?.length) metadata.imageCount = images.length;
					db.run(
						"INSERT INTO sends VALUES (?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata",
						[record.id, JSON.stringify(metadata)],
					);
					if (images?.length) {
						db.run("INSERT INTO images VALUES (?,?)", [record.id, JSON.stringify(images)]);
					}
				};
				if (!db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version) {
					for (const record of loadScheduledSends()) write(record);
					db.exec("PRAGMA user_version=1");
				}
				db.run("DELETE FROM retired WHERE expires < ?", [Date.now()]);
				const before = db
					.query<{ metadata: string }, []>("SELECT metadata FROM sends")
					.all()
					.map((row) => JSON.parse(row.metadata) as PersistedScheduledSend);
				let records = before;
				try {
					for (const file of readdirSync(journal)) {
						if (file.endsWith(".pending")) continue;
						const path = join(journal, file);
						const deletion = JSON.parse(readFileSync(path, "utf8")) as ScheduleDeletion;
						records = records.filter((r) =>
							"sessionId" in deletion
								? r.sessionId !== deletion.sessionId
								: r.workspaceId !== deletion.workspaceId,
						);
						applied.push(path);
					}
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
				const store: ScheduleTransaction = {
					records,
					retired: (id) => !!db.query("SELECT 1 FROM retired WHERE id=?").get(id),
					images: (record) => {
						if (!record.imageCount) return record.images;
						const row = db
							.query<{ payload: string }, [string]>("SELECT payload FROM images WHERE id=?")
							.get(record.id);
						if (!row) throw new Error("Scheduled images are unavailable.");
						return JSON.parse(row.payload) as ImageContent[];
					},
				};
				const value = change(store);
				const next = new Map(store.records.map((r) => [r.id, r]));
				for (const record of before) {
					if (!next.has(record.id)) {
						db.run("DELETE FROM images WHERE id=?", [record.id]);
						db.run("DELETE FROM sends WHERE id=?", [record.id]);
						db.run("INSERT OR REPLACE INTO retired VALUES (?,?)", [
							record.id,
							Date.now() + 8 * 86400000,
						]);
					} else if (next.get(record.id) === record) next.delete(record.id);
				}
				for (const record of next.values()) write(record);
				return value;
			})
			.immediate();
		for (const path of [...applied, join(dir, "scheduled-sends.json")]) {
			try {
				rmSync(path, { force: true });
			} catch {
				/* Already committed. Retry file cleanup on the next access. */
			}
		}
		return result;
	} finally {
		db.close();
	}
}
