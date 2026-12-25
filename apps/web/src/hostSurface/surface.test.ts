import { afterEach, expect, test } from "bun:test";
import { useAppStore } from "../store";
import { startHostSurface } from "./surface";

const replaced = new Map<string, PropertyDescriptor | undefined>();
const stub = (name: string, value: unknown) => {
	replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	Object.defineProperty(globalThis, name, { value, configurable: true });
};
const before = useAppStore.getState();
afterEach(() => {
	for (const [name, descriptor] of replaced) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
	replaced.clear();
	useAppStore.setState(before, true);
});

test("a project list that fails is asked for once per selection and once more after a reconnect", async () => {
	stub("location", { origin: "http://127.0.0.1:1", hash: "" });
	stub("window", new EventTarget());
	stub("__THINKRAIL_NATIVE_SURFACE__", {
		shellOrigin: "views://web",
		post() {},
		subscribe: () => () => {},
	});
	const project = (id: string) => ({ id, name: id, path: `/p/${id}`, slug: id, lastOpened: 1 });
	useAppStore.setState({
		status: "connected",
		projects: [project("p1"), project("p2")],
		workspaces: {},
		selectedProjectId: "p1",
	});
	const asked: string[] = [];
	const stop = startHostSurface(async (projectId) => {
		asked.push(projectId);
		throw new Error("no list");
	});
	try {
		for (let update = 0; update < 20; update += 1) {
			useAppStore.setState({ activeWorkspaceId: `w${update}` });
			await Bun.sleep(0);
		}
		expect(asked).toEqual(["p1"]);
		useAppStore.setState({ status: "disconnected" });
		useAppStore.setState({ status: "connected" });
		useAppStore.setState({ selectedProjectId: "p2" });
		expect(asked).toEqual(["p1", "p1", "p2"]);
	} finally {
		stop();
	}
});
