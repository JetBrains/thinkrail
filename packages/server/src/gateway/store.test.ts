import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayProviderDraft } from "@thinkrail/contracts";
import { GatewayInputError, GatewayStore } from "./store";

const root = mkdtempSync(join(tmpdir(), "trpi-gateway-store-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TEAM: GatewayProviderDraft = {
	name: "Team",
	kind: "anthropic",
	baseUrl: "https://api.anthropic.com",
	apiKey: "sk-first",
	models: [],
};

test("an edit without a key keeps the stored one only at the same origin", () => {
	const store = new GatewayStore(join(root, "keys"));
	const { id } = store.saveProvider(TEAM);
	const { apiKey: _key, ...edit } = { ...TEAM, id };

	store.saveProvider({ ...edit, baseUrl: "https://api.anthropic.com/proxy" });
	expect(store.upstream(id)).toMatchObject({
		baseUrl: "https://api.anthropic.com/proxy",
		apiKey: "sk-first",
	});

	const moved: GatewayProviderDraft = {
		...edit,
		kind: "openai-compatible",
		baseUrl: "https://api.openai.com/v1",
		models: ["gpt-4o"],
	};
	expect(() => store.saveProvider(moved)).toThrow(GatewayInputError);
	expect(store.upstream(id)).toMatchObject({ kind: "anthropic", apiKey: "sk-first" });
	store.saveProvider({ ...moved, apiKey: "sk-second" });
	expect(store.upstream(id)).toMatchObject({
		baseUrl: "https://api.openai.com/v1",
		apiKey: "sk-second",
	});
});

test("a new provider never takes the id a removed one's usage is counted under", () => {
	const dir = join(root, "ids");
	const store = new GatewayStore(dir);
	const { id } = store.saveProvider(TEAM);
	store.recordUsage("p_ada", id, null);
	store.removeProvider(id);
	store.flush();

	const next = new GatewayStore(dir).saveProvider({ ...TEAM, baseUrl: "https://other.example" });
	expect(id).toBe("team");
	expect(next.id).toBe("team-2");
});

test("a change that could not be written is not made, so trying it again writes it", () => {
	const dir = join(root, "full");
	const store = new GatewayStore(dir);
	const { id } = store.saveProvider(TEAM);
	const token = store.tokenFor("p_ada");
	const failing = (file: string, change: () => unknown) => {
		renameSync(join(dir, file), join(root, file));
		mkdirSync(join(dir, file, "in-the-way"), { recursive: true });
		expect(change).toThrow();
		rmSync(join(dir, file), { recursive: true });
		renameSync(join(root, file), join(dir, file));
	};

	failing("model-tokens.json", () => store.setModelAccess("p_ada", false));
	expect(store.tokenFor("p_ada")).toBe(token);
	store.setModelAccess("p_ada", false);
	failing("model-tokens.json", () => store.setModelAccess("p_ada", true));
	expect(store.revokedPeople()).toEqual(["p_ada"]);
	failing("providers.json", () => store.removeProvider(id));
	store.removeProvider(id);

	const next = new GatewayStore(dir);
	expect(next.providers()).toEqual([]);
	expect(next.revokedPeople()).toEqual(["p_ada"]);
});

test("a person being removed has no model access, also when dropping their token failed", () => {
	const dir = join(root, "removing");
	const store = new GatewayStore(dir);
	const token = store.tokenFor("p_ada") ?? "";
	expect(store.personOfToken(token)).toBe("p_ada");
	rmSync(join(dir, "model-tokens.json"));
	mkdirSync(join(dir, "model-tokens.json", "in-the-way"), { recursive: true });
	expect(() => store.beginRemoval("p_ada")).toThrow();
	expect(store.isBeingRemoved("p_ada")).toBe(true);
	expect(store.personOfToken(token)).toBeNull();
	expect(store.tokenFor("p_ada")).toBeNull();
});
