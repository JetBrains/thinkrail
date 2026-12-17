import { afterEach, describe, expect, test } from "bun:test";
import type { AuthInteraction, AuthType } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { LoginPush } from "@thinkrail/contracts";
import {
	activatePiRuntimeGeneration,
	configurePiRuntime,
	getPiRuntimeGeneration,
	piLoginOptions,
} from "../agent";
import {
	cancelAllLogins,
	cancelLogin,
	logoutProvider,
	resolveLogin,
	setLoginPublisher,
	setLogoutPublisher,
	startLogin,
} from "./providerLogin";

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

type LoginImpl = (providerId: string, interaction: AuthInteraction) => Promise<unknown>;

interface Harness {
	frames: LoginPush[];
	publications: Parameters<Parameters<typeof setLoginPublisher>[0]>[];
	loginCalls: () => [string, AuthType][];
	logoutCalls: () => string[];
	lastSignal: () => AbortSignal | undefined;
	lastInteraction: () => AuthInteraction | undefined;
	lastOptions: () => unknown;
}

function install(loginImpl: LoginImpl): Harness {
	const frames: LoginPush[] = [];
	const publications: Harness["publications"] = [];
	setLoginPublisher((...args) => {
		publications.push(args);
		frames.push(args[0]);
	});

	const logins: [string, AuthType][] = [];
	const logout: string[] = [];
	let signal: AbortSignal | undefined;
	let interaction: AuthInteraction | undefined;
	let options: unknown;

	const runtime = {
		login: (providerId: string, type: AuthType, i: AuthInteraction, o?: unknown) => {
			logins.push([providerId, type]);
			options = o;
			signal = i.signal;
			interaction = i;
			return loginImpl(providerId, i);
		},
		logout: async (id: string) => {
			logout.push(id);
		},
	} as unknown as ModelRuntime;

	configurePiRuntime(runtime);
	return {
		frames,
		publications,
		loginCalls: () => logins,
		logoutCalls: () => logout,
		lastSignal: () => signal,
		lastInteraction: () => interaction,
		lastOptions: () => options,
	};
}

afterEach(() => {
	cancelAllLogins();
	setLoginPublisher(() => {});
	setLogoutPublisher(() => {});
	configurePiRuntime(null);
});

describe("startLogin", () => {
	test("returns a handle synchronously (the flow runs detached, never awaited)", () => {
		const { frames } = install(() => new Promise(() => {}));
		const { loginId } = startLogin("anthropic");
		expect(loginId).toMatch(/^login_\d+$/);
		expect(frames).toEqual([]);
	});

	test("refuses a provider the host hides, before pi's login runs", async () => {
		const h = install(async () => {});
		expect(() => startLogin("google-ai-ultra")).toThrow("Unknown provider: google-ai-ultra");
		await tick();
		expect(h.loginCalls()).toEqual([]);
		expect(h.frames).toEqual([]);
	});

	test.each(["configure", "activate"])(
		"delayed success retains its login generation after %s",
		async (cutover) => {
			const replacement = install(async () => {});
			const replacementGeneration = await getPiRuntimeGeneration();
			const completion = Promise.withResolvers<void>();
			const h = install(async (_id, i) => {
				i.notify({ type: "progress", message: "Waiting" });
				await completion.promise;
				i.notify({ type: "progress", message: "Done" });
			});
			const originalGeneration = await getPiRuntimeGeneration();
			const { loginId } = startLogin("anthropic");
			await tick();
			expect(h.loginCalls()).toEqual([["anthropic", "oauth"]]);

			if (cutover === "configure") configurePiRuntime(replacementGeneration.runtime);
			else activatePiRuntimeGeneration(replacementGeneration);
			const currentGeneration = await getPiRuntimeGeneration();
			expect(currentGeneration).not.toBe(originalGeneration);
			expect(currentGeneration.runtime).toBe(replacementGeneration.runtime);

			completion.resolve();
			await tick();
			expect(h.frames).toEqual([
				{ loginId, providerId: "anthropic", frame: { kind: "progress", message: "Waiting" } },
				{ loginId, providerId: "anthropic", frame: { kind: "progress", message: "Done" } },
				{ loginId, providerId: "anthropic", frame: { kind: "success" } },
			]);
			expect(h.publications.slice(0, 2)).toEqual(h.frames.slice(0, 2).map((push) => [push]));
			expect(h.publications.at(-1)?.[1]).toBe(originalGeneration);
			expect(replacement.loginCalls()).toEqual([]);
		},
	);

	test("passes pi's login options so flows that need a device id (ChatGPT) can run", async () => {
		const h = install(async () => {});
		startLogin("openai");
		await tick();
		expect(h.lastOptions()).toBe(piLoginOptions);
	});

	test("device-code flow: pushes deviceCode, then success (as an oauth login)", async () => {
		const h = install(async (_id, i) => {
			i.notify({ type: "device_code", userCode: "WDJB-MJHT", verificationUri: "https://x/device" });
		});
		const { loginId } = startLogin("github-copilot");
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["deviceCode", "success"]);
		expect(h.frames[0]).toEqual({
			loginId,
			providerId: "github-copilot",
			frame: {
				kind: "deviceCode",
				userCode: "WDJB-MJHT",
				verificationUri: "https://x/device",
			},
		});
		expect(h.loginCalls()).toEqual([["github-copilot", "oauth"]]);
	});

	test("progress + info notifications stream through, then the terminal success frame", async () => {
		const h = install(async (_id, i) => {
			i.notify({ type: "progress", message: "Polling device…" });
			i.notify({ type: "device_code", userCode: "WDJB-MJHT", verificationUri: "https://x/device" });
			i.notify({ type: "info", message: "See the docs", links: [{ url: "https://docs.example" }] });
		});
		startLogin("github-copilot");
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual([
			"progress",
			"deviceCode",
			"progress",
			"success",
		]);
		expect(h.frames[0]?.frame).toEqual({ kind: "progress", message: "Polling device…" });
		expect(h.frames[2]?.frame).toEqual({
			kind: "progress",
			message: "See the docs https://docs.example",
		});
	});

	test("select round-trip: a parked frame is answered by loginReply, then the flow completes", async () => {
		let chosen: string | undefined;
		const h = install(async (_id, i) => {
			chosen = await i.prompt({
				type: "select",
				message: "How do you want to sign in?",
				options: [
					{ id: "max", label: "Claude Pro/Max" },
					{ id: "api", label: "API console" },
				],
			});
		});
		const { loginId } = startLogin("anthropic");
		await tick();
		expect(h.frames.at(-1)?.frame).toEqual({
			kind: "select",
			message: "How do you want to sign in?",
			options: [
				{ id: "max", label: "Claude Pro/Max" },
				{ id: "api", label: "API console" },
			],
		});
		resolveLogin({ loginId, value: "max" });
		await tick();
		expect(chosen).toBe("max");
		expect(h.frames.at(-1)?.frame.kind).toBe("success");
	});

	test('an empty prompt reply reaches pi as "" — not swallowed as a cancel (Copilot github.com path)', async () => {
		let answered: string | undefined;
		const h = install(async (_id, i) => {
			answered = await i.prompt({
				type: "text",
				message: "GitHub Enterprise URL/domain (blank for github.com)",
				placeholder: "company.ghe.com",
			});
		});
		const { loginId } = startLogin("github-copilot");
		await tick();
		expect(h.frames.at(-1)?.frame).toEqual({
			kind: "prompt",
			message: "GitHub Enterprise URL/domain (blank for github.com)",
			placeholder: "company.ghe.com",
			allowEmpty: true,
		});
		resolveLogin({ loginId, value: "" });
		await tick();
		expect(answered).toBe("");
		expect(h.frames.at(-1)?.frame.kind).toBe("success");
	});

	test("authUrl + concurrent paste: notify shows the URL while a manual_code prompt awaits a paste", async () => {
		let pasted: string | undefined;
		const h = install(async (_id, i) => {
			i.notify({ type: "auth_url", url: "https://provider/authorize?x=1" });
			pasted = await i.prompt({ type: "manual_code", message: "Paste the authorization code" });
		});
		const { loginId } = startLogin("openai-codex");
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["authUrl", "prompt"]);
		expect(h.frames[0]?.frame).toMatchObject({
			kind: "authUrl",
			url: "https://provider/authorize?x=1",
		});
		resolveLogin({ loginId, value: "the-code" });
		await tick();
		expect(pasted).toBe("the-code");
		expect(h.frames.at(-1)?.frame.kind).toBe("success");
		expect(JSON.stringify(h.frames)).not.toContain("the-code");
	});

	test("pi aborting a prompt's signal (race lost) settles the parked input; a late reply is a no-op", async () => {
		const promptAbort = new AbortController();
		const h = install(async (_id, i) => {
			await i
				.prompt({ type: "manual_code", message: "Paste code", signal: promptAbort.signal })
				.catch(() => "callback-won");
		});
		const { loginId } = startLogin("anthropic");
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt"]);
		promptAbort.abort();
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt", "success"]);
		resolveLogin({ loginId, value: "late" });
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt", "success"]);
	});

	test("error path: a rejected login() pushes an error frame with the message", async () => {
		const h = install(async () => {
			throw new Error("provider said no");
		});
		startLogin("anthropic");
		await tick();
		expect(h.frames).toEqual([
			{
				loginId: expect.any(String),
				providerId: "anthropic",
				frame: { kind: "error", message: "provider said no" },
			},
		]);
		expect(h.publications).toEqual(h.frames.map((push) => [push]));
	});
});

describe("cancelLogin", () => {
	test("aborts the signal AND rejects the parked prompt — and pushes no stray terminal frame", async () => {
		const h = install(async (_id, i) => {
			await i.prompt({ type: "text", message: "Paste code" });
		});
		const { loginId } = startLogin("anthropic");
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt"]);

		cancelLogin(loginId);
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt"]);
		expect(h.lastSignal()?.aborted).toBe(true);
		expect(h.publications).toEqual(h.frames.map((push) => [push]));
	});

	test("a login resolving after cancellation publishes neither success nor generation context", async () => {
		const completion = Promise.withResolvers<void>();
		const h = install(async (_id, i) => {
			i.notify({ type: "progress", message: "Waiting" });
			await completion.promise;
		});
		const { loginId } = startLogin("anthropic");
		await tick();

		cancelLogin(loginId);
		completion.resolve();
		await tick();
		expect(h.lastSignal()?.aborted).toBe(true);
		expect(h.publications).toEqual([
			[{ loginId, providerId: "anthropic", frame: { kind: "progress", message: "Waiting" } }],
		]);
	});

	test("an interaction firing after cancel pushes no stray frame (push guards on settled)", async () => {
		const h = install(async (_id, i) => {
			await i.prompt({ type: "text", message: "code" });
		});
		const { loginId } = startLogin("anthropic");
		await tick();
		cancelLogin(loginId);
		await tick();
		h.lastInteraction()?.notify({ type: "progress", message: "late progress" });
		h.lastInteraction()?.notify({ type: "auth_url", url: "https://late" });
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt"]);
	});

	test("a reply after cancel is a no-op (the login is gone)", async () => {
		const h = install(async (_id, i) => {
			await i.prompt({ type: "text", message: "code" });
		});
		const { loginId } = startLogin("anthropic");
		await tick();
		cancelLogin(loginId);
		resolveLogin({ loginId, value: "late" });
		await tick();
		expect(h.frames.map((f) => f.frame.kind)).toEqual(["prompt"]);
	});

	test("a new login for the same provider supersedes an abandoned one with a terminal frame", async () => {
		const signals: (AbortSignal | undefined)[] = [];
		const h = install(async (_id, i) => {
			signals.push(i.signal);
			await i.prompt({ type: "select", message: "method", options: [{ id: "a", label: "A" }] });
		});
		const superseded: string[] = [];
		const first = startLogin("anthropic");
		const other = startLogin("openai-codex");
		await tick();
		const second = startLogin("anthropic", "oauth", (id) => superseded.push(id));
		await tick();

		expect(signals.map((s) => s?.aborted)).toEqual([true, false, false]);
		expect(superseded).toEqual([first.loginId]);
		expect(h.frames.map((f) => [f.loginId, f.frame.kind])).toEqual([
			[first.loginId, "select"],
			[other.loginId, "select"],
			[first.loginId, "error"],
			[second.loginId, "select"],
		]);
		resolveLogin({ loginId: first.loginId, value: "a" });
		resolveLogin({ loginId: second.loginId, value: "a" });
		await tick();
		expect(h.frames.at(-1)).toEqual({
			loginId: second.loginId,
			providerId: "anthropic",
			frame: { kind: "success" },
		});
	});

	test("cancelAllLogins settles every in-flight login", async () => {
		const signals: (AbortSignal | undefined)[] = [];
		install(async (_id, i) => {
			signals.push(i.signal);
			await i.prompt({ type: "text", message: "code" });
		});
		startLogin("anthropic");
		startLogin("openai-codex");
		await tick();
		cancelAllLogins();
		await tick();
		expect(signals).toHaveLength(2);
		expect(signals.every((s) => s?.aborted)).toBe(true);
	});
});

describe("api-key login / logoutProvider", () => {
	test("startLogin with type api_key drives the provider-owned key flow over the same bridge (#97)", async () => {
		let stored: string | undefined;
		const h = install(async (_id, i) => {
			stored = await i.prompt({ type: "secret", message: "Enter your OpenAI API key" });
			return { type: "api_key", key: stored };
		});
		const generation = await getPiRuntimeGeneration();
		const { loginId } = startLogin("openai", "api_key");
		await tick();
		expect(h.loginCalls()).toEqual([["openai", "api_key"]]);
		expect(h.frames.at(-1)?.frame.kind).toBe("prompt");

		resolveLogin({ loginId, value: "sk-abc" });
		await tick();
		expect(stored).toBe("sk-abc");
		expect(h.frames.at(-1)?.frame.kind).toBe("success");
		expect(h.publications.at(-1)?.[1]).toBe(generation);
		expect(JSON.stringify(h.frames)).toBe(
			JSON.stringify([
				{
					loginId,
					providerId: "openai",
					frame: { kind: "prompt", message: "Enter your OpenAI API key", secret: true },
				},
				{ loginId, providerId: "openai", frame: { kind: "success" } },
			]),
		);
		expect(JSON.stringify(h.frames)).not.toContain("sk-abc");
	});

	test("startLogin defaults to the oauth flow when no type is given", async () => {
		const h = install(async () => {});
		startLogin("anthropic");
		await tick();
		expect(h.loginCalls()).toEqual([["anthropic", "oauth"]]);
	});

	test("logoutProvider removes the credential through the runtime, then announces the change", async () => {
		const h = install(async () => {});
		const announced: string[][] = [];
		setLogoutPublisher(() => announced.push([...h.logoutCalls()]));
		await logoutProvider("anthropic");
		expect(h.logoutCalls()).toEqual(["anthropic"]);
		expect(announced).toEqual([["anthropic"]]);
	});
});
