import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { HostPorts } from "./ports";

const free = () => {};
const busy =
	(...ports: number[]) =>
	(port: number) => {
		if (ports.includes(port)) throw Object.assign(new Error("in use"), { code: "EADDRINUSE" });
	};

const root = mkdtempSync(join(tmpdir(), "trpi-host-ports-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("each person keeps the lowest port never handed out, across restarts, and never shares it", () => {
	const range = { first: 9000, last: 9003 };
	const ports = new HostPorts(root, range, [9001]);
	expect(ports.portOf("p_ada", free)).toBe(9000);
	expect(ports.portOf("p_dana", free)).toBe(9002);
	expect(ports.portOf("p_ada", free)).toBe(9000);
	expect(statSync(join(root, "host-ports.json")).mode & 0o777).toBe(0o600);

	const restarted = new HostPorts(root, range, [9001]);
	expect(restarted.all().sort()).toEqual([9000, 9002]);
	expect(restarted.personAt(9002)).toBe("p_dana");
	expect(restarted.personAt(9003)).toBeUndefined();
	expect(restarted.portOf("p_lev", free)).toBe(9003);
	let refused: unknown;
	try {
		restarted.portOf("p_mo", free);
	} catch (error) {
		refused = error;
	}
	expect(errorCodeOf(refused)).toBe("GATEWAY_PORTS_EXHAUSTED");
});

test("a port another program holds is skipped and never kept; a person's own port is never replaced", () => {
	const dir = join(root, "busy");
	const ports = new HostPorts(dir, { first: 9000, last: 9002 }, []);
	expect(ports.portOf("p_ada", busy(9000))).toBe(9001);
	expect(new HostPorts(dir, { first: 9000, last: 9002 }, []).all()).toEqual([9001]);
	expect(() => ports.portOf("p_ada", busy(9001))).toThrow("in use");
	expect(ports.heldBy("p_ada")).toBe(9001);
	expect(ports.portOf("p_dana", free)).toBe(9000);
	const denied = () => {
		throw new Error("permission denied");
	};
	expect(() => ports.portOf("p_lev", denied)).toThrow("permission denied");
	expect(ports.heldBy("p_lev")).toBeUndefined();
});
