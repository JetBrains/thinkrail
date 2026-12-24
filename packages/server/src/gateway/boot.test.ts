import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { requireSharedBinary } from "./binary";
import { bootGateway } from "./boot";

const root = mkdtempSync(join(tmpdir(), "trpi-gateway-boot-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function binaryIn(folder: string, mode: number): string {
	mkdirSync(folder, { recursive: true });
	const path = join(folder, "thinkrail");
	writeFileSync(path, "");
	chmodSync(path, mode);
	return path;
}

const refusalOf = (binary: string): unknown => {
	try {
		requireSharedBinary(binary);
		return undefined;
	} catch (error) {
		return error;
	}
};

test("the gateway does not start on an executable people's Linux users cannot run, and says where it is closed", async () => {
	const home = join(root, "home");
	const binary = binaryIn(join(home, ".local", "bin"), 0o755);
	chmodSync(home, 0o700);
	const dir = join(root, "gateway");
	const started = await bootGateway({
		port: 0,
		hostname: "127.0.0.1",
		llmPort: 0,
		hostPorts: { first: 41_000, last: 41_001 },
		dir,
		thinkrailBinary: binary,
	}).catch((error: unknown) => error);
	if (typeof started === "object" && started !== null && "stop" in started) {
		(started as { stop(): void }).stop();
	}
	expect(errorCodeOf(started)).toBe("SPAWNER_INVALID_SPEC");
	expect(String(started)).toContain("is closed to other users of this machine");
	expect(existsSync(dir)).toBe(false);
});

test.skipIf(process.platform === "win32")(
	"an executable open to everyone passes; a closed file, a link into a closed folder and a missing one do not",
	() => {
		expect(refusalOf("/bin/sh")).toBeUndefined();
		const open = join(root, "open");
		expect(String(refusalOf(binaryIn(open, 0o700)))).toContain("closed");
		const link = join(root, "link");
		symlinkSync(binaryIn(join(root, "closed"), 0o755), link);
		chmodSync(join(root, "closed"), 0o700);
		expect(String(refusalOf(link))).toContain("closed");
		expect(String(refusalOf(join(root, "none")))).toContain("There is no thinkrail executable");
	},
);
