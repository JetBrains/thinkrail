export const REMOTE_PROBE_TIMEOUT_MS = 5_000;

export type RemoteFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProbeRemoteHostOptions {
	readonly fetchImpl?: RemoteFetch;
	readonly timeoutMs?: number;
}

export async function probeRemoteHost(
	origin: string,
	options: ProbeRemoteHostOptions = {},
): Promise<boolean> {
	const fetchImpl: RemoteFetch = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? REMOTE_PROBE_TIMEOUT_MS;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetchImpl(`${origin}/`, {
			method: "GET",
			signal: controller.signal,
		});
		try {
			await response.body?.cancel();
		} catch {}
		return response.ok;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

export interface RemoteHostWaitOptions {
	readonly probe?: () => Promise<boolean>;
	readonly prompt: (origin: string) => Promise<boolean>;
}

export async function waitForRemoteHost(
	origin: string,
	options: RemoteHostWaitOptions,
): Promise<boolean> {
	const probe = options.probe ?? (() => probeRemoteHost(origin));
	for (;;) {
		if (await probe()) return true;
		if (!(await options.prompt(origin))) return false;
	}
}
