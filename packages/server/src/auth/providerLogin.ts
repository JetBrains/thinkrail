import type { AuthInteraction, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { LoginFrame, LoginPush, LoginReply } from "@thinkrail/contracts";
import {
	isHiddenProvider,
	type PiRuntimeGeneration,
	piLoginOptions,
	recheckAnthropicExtraUsage,
	usePiRuntime,
} from "../agent";

let publish: (push: LoginPush, generation?: PiRuntimeGeneration) => void = () => {};
export function setLoginPublisher(
	fn: (push: LoginPush, generation?: PiRuntimeGeneration) => void,
): void {
	publish = fn;
}

let publishLogout: () => void = () => {};
export function setLogoutPublisher(fn: () => void): void {
	publishLogout = fn;
}

let seq = 0;
const nextId = (): string => `login_${++seq}`;

interface Pending {
	providerId: string;
	abort: AbortController;
	resolveInput?: (value: string | undefined) => void;
	settled: boolean;
}
const logins = new Map<string, Pending>();

function terminate(loginId: string): Pending | undefined {
	const entry = logins.get(loginId);
	if (!entry || entry.settled) return undefined;
	entry.settled = true;
	logins.delete(loginId);
	return entry;
}

function frameForPrompt(prompt: AuthPrompt): LoginFrame {
	if (prompt.type === "select") {
		return {
			kind: "select",
			message: prompt.message,
			options: prompt.options.map((o) => ({ id: o.id, label: o.label })),
		};
	}
	return {
		kind: "prompt",
		message: prompt.message,
		...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
		...(prompt.type === "text" ? { allowEmpty: true } : {}),
		...(prompt.type === "secret" ? { secret: true } : {}),
	};
}

const SUPERSEDED_LOGIN_MESSAGE = "Another sign-in for this provider replaced this one.";

export function startLogin(
	providerId: string,
	type: AuthType = "oauth",
	onSuperseded: (loginId: string) => void = () => {},
): { loginId: string } {
	if (isHiddenProvider(providerId)) throw new Error(`Unknown provider: ${providerId}`);
	for (const [id, pending] of [...logins]) {
		if (pending.providerId !== providerId) continue;
		onSuperseded(id);
		cancelLogin(id);
		publish({
			loginId: id,
			providerId,
			frame: { kind: "error", message: SUPERSEDED_LOGIN_MESSAGE },
		});
	}
	const loginId = nextId();
	const entry: Pending = { providerId, abort: new AbortController(), settled: false };
	logins.set(loginId, entry);

	const push = (frame: LoginFrame): void => {
		if (!entry.settled) publish({ loginId, providerId, frame });
	};

	const awaitInput = (frame: LoginFrame, signal?: AbortSignal): Promise<string | undefined> =>
		new Promise((resolve) => {
			const settle = (value: string | undefined): void => {
				if (entry.resolveInput === settle) delete entry.resolveInput;
				resolve(value);
			};
			entry.resolveInput = settle;
			signal?.addEventListener("abort", () => settle(undefined), { once: true });
			push(frame);
		});

	const interaction: AuthInteraction = {
		signal: entry.abort.signal,
		notify: (event) => {
			switch (event.type) {
				case "auth_url":
					push({
						kind: "authUrl",
						url: event.url,
						...(event.instructions ? { instructions: event.instructions } : {}),
					});
					break;
				case "device_code":
					push({
						kind: "deviceCode",
						userCode: event.userCode,
						verificationUri: event.verificationUri,
						...(event.expiresInSeconds ? { expiresInSeconds: event.expiresInSeconds } : {}),
					});
					break;
				case "progress":
					push({ kind: "progress", message: event.message });
					break;
				case "info":
					push({
						kind: "progress",
						message: [event.message, ...(event.links ?? []).map((l) => l.url)].join(" "),
					});
					break;
			}
		},
		prompt: async (prompt) => {
			const value = await awaitInput(frameForPrompt(prompt), prompt.signal);
			if (value === undefined) throw new Error("Login cancelled");
			return value;
		},
	};

	void usePiRuntime(async (runtime, generation) => {
		await runtime.login(providerId, type, interaction, piLoginOptions);
		return generation;
	})
		.then((generation) => {
			if (terminate(loginId)) {
				publish({ loginId, providerId, frame: { kind: "success" } }, generation);
			}
			if (providerId === "anthropic") recheckAnthropicExtraUsage();
		})
		.catch((err: unknown) => {
			if (terminate(loginId)) {
				publish({
					loginId,
					providerId,
					frame: {
						kind: "error",
						message: err instanceof Error ? err.message : String(err),
					},
				});
			}
		});

	return { loginId };
}

export function resolveLogin(reply: LoginReply): void {
	logins.get(reply.loginId)?.resolveInput?.(reply.value);
}

export function cancelLogin(loginId: string): void {
	const entry = terminate(loginId);
	if (!entry) return;
	entry.abort.abort();
	entry.resolveInput?.(undefined);
}

export function cancelAllLogins(): void {
	for (const loginId of [...logins.keys()]) cancelLogin(loginId);
}

export async function logoutProvider(providerId: string): Promise<void> {
	await usePiRuntime((runtime) => runtime.logout(providerId));
	publishLogout();
}
