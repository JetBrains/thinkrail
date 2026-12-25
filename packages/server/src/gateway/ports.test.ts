import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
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
	const ports = new HostPorts(root, range, () => [9001]);
	expect(ports.portOf("p_ada", free)).toBe(9000);
	expect(ports.portOf("p_dana", free)).toBe(9002);
	expect(ports.portOf("p_ada", free)).toBe(9000);
	expect(statSync(join(root, "host-ports.json")).mode & 0o777).toBe(0o600);

	const restarted = new HostPorts(root, range, () => [9001]);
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
	const ports = new HostPorts(dir, { first: 9000, last: 9002 }, () => []);
	expect(ports.portOf("p_ada", busy(9000))).toBe(9001);
	expect(new HostPorts(dir, { first: 9000, last: 9002 }, () => []).all()).toEqual([9001]);
	expect(() => ports.portOf("p_ada", busy(9001))).toThrow("in use");
	expect(ports.heldBy("p_ada")).toBe(9001);
	expect(ports.portOf("p_dana", free)).toBe(9000);
	const denied = () => {
		throw new Error("permission denied");
	};
	expect(() => ports.portOf("p_lev", denied)).toThrow("permission denied");
	expect(ports.heldBy("p_lev")).toBeUndefined();
});

test("a port handed out under another range is nobody else's after the range moves away and back", () => {
	const dir = join(root, "moved");
	const wide = { first: 9000, last: 9003 };
	const narrow = { first: 9001, last: 9003 };
	expect(new HostPorts(dir, wide, () => []).portOf("p_ada", free)).toBe(9000);

	const moved = new HostPorts(dir, narrow, () => []);
	moved.commitRetired();
	expect(moved.portOf("p_bob", free)).toBe(9001);
	expect(moved.personAt(9000)).toBeUndefined();

	const back = new HostPorts(dir, wide, () => []);
	expect(back.portOf("p_cal", free)).toBe(9002);
	expect(back.portOf("p_ada", free)).toBe(9003);
	expect(back.personAt(9000)).toBeUndefined();
});

test("a range the gateway never served under retires nothing", () => {
	const dir = join(root, "never-served");
	const wide = { first: 9000, last: 9000 };
	new HostPorts(dir, wide, () => []).portOf("p_ada", free);
	expect(new HostPorts(dir, { first: 9001, last: 9001 }, () => []).all()).toEqual([]);

	expect(new HostPorts(dir, wide, () => []).portOf("p_ada", free)).toBe(9000);
});

test("a narrower range retires a port once the gateway serves, also when nobody is given a port before the range is back", () => {
	const dir = join(root, "untouched");
	const wide = { first: 9000, last: 9002 };
	new HostPorts(dir, wide, () => []).portOf("p_ada", free);
	new HostPorts(dir, { first: 9001, last: 9002 }, () => []).commitRetired();

	const back = new HostPorts(dir, wide, () => []);
	expect(back.all()).toEqual([]);
	expect(back.portOf("p_ada", free)).toBe(9001);
});

test("a record of ports that cannot be read stops the gateway instead of giving ports out again", () => {
	const range = { first: 9000, last: 9002 };
	for (const [name, text] of [
		["cut", '{"people":{"p_ada":90'],
		["shapeless", "[]"],
		["bad-port", '{"people":{"p_ada":"9000"},"retired":[]}'],
		["shared", '{"people":{"p_ada":9000,"p_dana":9000},"retired":[]}'],
	] as const) {
		const dir = join(root, name);
		mkdirSync(dir);
		writeFileSync(join(dir, "host-ports.json"), text);
		let refused: unknown;
		try {
			new HostPorts(dir, range, () => []);
		} catch (error) {
			refused = error;
		}
		expect(errorCodeOf(refused)).toBe("GATEWAY_STATE_UNREADABLE");
	}
});

test("a port that could not be kept on disk is given to nobody", () => {
	const dir = join(root, "unwritable");
	const ports = new HostPorts(dir, { first: 9000, last: 9001 }, () => []);
	writeFileSync(dir, "");
	expect(() => ports.portOf("p_ada", free)).toThrow();
	expect(ports.heldBy("p_ada")).toBeUndefined();
});
