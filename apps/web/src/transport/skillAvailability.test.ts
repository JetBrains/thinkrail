import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { SKILL_AVAILABILITY_PROTOCOL_VERSION, type SlashCommandInfo } from "@thinkrail/contracts";
import { selectSkillAvailable, selectSkillScopePending, useAppStore } from "../store";
import { ensureSkillNames } from "./skillAvailability";
import * as wireTransport from "./wireTransport";

type Reply = (commands: SlashCommandInfo[]) => void;

let calls: unknown[] = [];
let replies: Reply[] = [];
let spy: ReturnType<typeof spyOn>;

const command = (name: string) => ({ name }) as SlashCommandInfo;

beforeEach(() => {
	calls = [];
	replies = [];
	useAppStore.setState({
		protocolVersion: SKILL_AVAILABILITY_PROTOCOL_VERSION,
		skillNamesByScope: {},
		skillNamesRevision: 0,
	});
	spy = spyOn(wireTransport, "getTransport").mockReturnValue({
		request: (_method: string, params: unknown) => {
			calls.push(params);
			return new Promise<SlashCommandInfo[]>((resolve) => replies.push(resolve));
		},
	} as unknown as ReturnType<typeof wireTransport.getTransport>);
});

afterEach(() => spy.mockRestore());

test("one in-flight request serves every caller of a scope, and a loaded scope is not refetched", async () => {
	const first = ensureSkillNames("p1");
	const second = ensureSkillNames("p1");
	expect(calls).toEqual([{ projectId: "p1" }]);
	replies[0]?.([command("skill:a")]);
	await Promise.all([first, second]);
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual(["skill:a"]);
	await ensureSkillNames("p1");
	expect(calls).toHaveLength(1);
});

test("the host-wide scope asks without a project", async () => {
	const done = ensureSkillNames(null);
	expect(calls).toEqual([{}]);
	replies[0]?.([command("skill:a")]);
	await done;
	expect(useAppStore.getState().skillNamesByScope[""]).toEqual(["skill:a"]);
});

test("a reply invalidated in flight is discarded and the scope is asked again", async () => {
	const done = ensureSkillNames("p1");
	useAppStore.setState({ skillNamesByScope: {}, skillNamesRevision: 1 });
	replies[0]?.([command("skill:stale")]);
	await Promise.resolve();
	await Promise.resolve();
	expect(useAppStore.getState().skillNamesByScope.p1).toBeUndefined();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(calls).toHaveLength(2);
	replies[1]?.([command("skill:fresh")]);
	await done;
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual(["skill:fresh"]);
});

test("an older host is never asked", async () => {
	useAppStore.setState({ protocolVersion: SKILL_AVAILABILITY_PROTOCOL_VERSION - 1 });
	await ensureSkillNames("p1");
	expect(calls).toHaveLength(0);
});

test("a rejected skill.list installs an empty list so the scope is no longer pending", async () => {
	spy.mockReturnValue({
		request: () => Promise.reject(new Error("boom")),
	} as unknown as ReturnType<typeof wireTransport.getTransport>);
	await ensureSkillNames("p1");
	const state = useAppStore.getState();
	expect(state.skillNamesByScope.p1).toEqual([]);
	expect(selectSkillScopePending(state, "p1")).toBe(false);
	expect(selectSkillAvailable(state, "a", "p1")).toBe(false);
});

test("a refresh of a cached empty scope picks up a skill installed since", async () => {
	const first = ensureSkillNames("p1");
	replies[0]?.([]);
	await first;
	expect(selectSkillAvailable(useAppStore.getState(), "a", "p1")).toBe(false);
	const again = ensureSkillNames("p1", { refresh: true });
	expect(calls).toHaveLength(2);
	replies[1]?.([command("skill:a")]);
	await again;
	expect(selectSkillAvailable(useAppStore.getState(), "a", "p1")).toBe(true);
});

test("a refresh keeps the loaded list visible while in flight and joins an in-flight request", async () => {
	useAppStore.setState({ skillNamesByScope: { p1: ["skill:old"] } });
	const first = ensureSkillNames("p1", { refresh: true });
	const second = ensureSkillNames("p1", { refresh: true });
	expect(calls).toHaveLength(1);
	expect(selectSkillScopePending(useAppStore.getState(), "p1")).toBe(false);
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual(["skill:old"]);
	replies[0]?.([command("skill:new")]);
	await Promise.all([first, second]);
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual(["skill:new"]);
});

test("a failed refresh keeps the loaded list", async () => {
	useAppStore.setState({ skillNamesByScope: { p1: ["skill:old"] } });
	spy.mockReturnValue({
		request: () => Promise.reject(new Error("boom")),
	} as unknown as ReturnType<typeof wireTransport.getTransport>);
	await ensureSkillNames("p1", { refresh: true });
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual(["skill:old"]);
});

test("a refresh on an unloaded scope that fails installs an empty list", async () => {
	spy.mockReturnValue({
		request: () => Promise.reject(new Error("boom")),
	} as unknown as ReturnType<typeof wireTransport.getTransport>);
	await ensureSkillNames("p1", { refresh: true });
	expect(useAppStore.getState().skillNamesByScope.p1).toEqual([]);
});

test("a refresh is skipped on an older host", async () => {
	useAppStore.setState({
		protocolVersion: SKILL_AVAILABILITY_PROTOCOL_VERSION - 1,
		skillNamesByScope: { p1: [] },
	});
	await ensureSkillNames("p1", { refresh: true });
	expect(calls).toHaveLength(0);
});
