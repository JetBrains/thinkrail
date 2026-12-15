import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	watch,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { JBCENTRAL_STATUS_TTL_MS } from "@thinkrail/shared/jbcentral";
import {
	configurePiRuntime,
	configurePiRuntimeFactory,
	createSession,
	disposeAllSessions,
	getPiRuntimeGeneration,
	getSessionMessages,
	listAvailableModels,
	refreshInstalledExtensions,
	setSessionManagerFactory,
	usePiRuntime,
} from "../agent";
import {
	fixtureProviderExtensionRuns,
	fixtureProviderExtensionSource,
} from "../agent/packages/testFixtures";
import { installedExtensions, serverExtensions, startInstalledExtensions } from "../extensions";
import { writeExtension } from "../extensions/installed/testFixtures";
import { resetConfigCache } from "../settings";
import {
	connectJbcentral,
	disconnectJbcentral,
	getJbcentralQuota,
	getJbcentralStatus,
	initializeJbcentralRuntime,
	jbcentralLogin,
	resetJbcentralStateForTests,
	setJbcentralChangedPublisher,
	startProxyJbcentral,
	updateJbcentral,
} from "./jbcentral";
import { getProviderStatus } from "./providerStatus";

function syntheticExtension(modelId: string, { fails = false }: { fails?: boolean } = {}): string {
	return `
const model = {
  id: ${JSON.stringify(modelId)},
  name: ${JSON.stringify(modelId)},
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100000,
  maxTokens: 4096,
};
export default function syntheticCentralExtension(pi) {
  globalThis.__thinkrailCentralArtifactRuns = (globalThis.__thinkrailCentralArtifactRuns ?? 0) + 1;
  pi.registerProvider("anthropic", {
    baseUrl: "https://synthetic-central.invalid/anthropic",
    apiKey: "synthetic-proxy-key",
    name: "synthetic-sensitive-provider-name",
  });
  pi.registerProvider("central-test", {
    api: "openai-completions",
    baseUrl: "https://synthetic-central.invalid",
    apiKey: "synthetic-test-key",
    models: [{ ...model, api: "openai-completions" }],
  });
  ${fails ? 'throw new Error("synthetic-private-artifact-diagnostic");' : ""}
}
`;
}

function centralArtifactRuns(): number {
	return (
		(globalThis as { __thinkrailCentralArtifactRuns?: number }).__thinkrailCentralArtifactRuns ?? 0
	);
}

const fakeAir = `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$THINKRAIL_CENTRAL_TEST_LOG"
case "$1" in
  --version)
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/malformed" ]; then
      printf 'air synthetic-sensitive-version-output (commit: 0000000, built: test)\\n'
    elif [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/outdated" ]; then
      printf 'air 2.99.0 (commit: 0000000, built: independently-authored test metadata)\\n'
    elif [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/newer" ]; then
      printf 'air 3.4.0 (commit: 0000000, built: independently-authored test metadata)\\n'
    else
      printf 'air 3.2.0 (commit: 0000000, built: independently-authored test metadata)\\n'
    fi
    ;;
  status)
    while [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/status-wait" ]; do sleep 0.01; done
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/signed-out" ]; then
      printf '\\033[1mAuth      \\033[m \\033[1mnot connected\\033[m\\n'
    else
      printf '\\033[1mAuth      \\033[m \\033[1mSynthetic Access\\033[m\\n'
    fi
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/proxy-stopped" ]; then
      printf '\\033[1mProxy     \\033[m \\033[1mstopped\\033[m\\n'
    else
      printf '\\033[1mProxy     \\033[m \\033[1mrunning on port 19516\\033[m\\n'
    fi
    printf 'synthetic-sensitive-child-output\\n'
    ;;
  limit)
    [ "$2" = "--json" ]
    quota_alt=0
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/quota-alt" ]; then quota_alt=1; fi
    while [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/quota-wait" ]; do sleep 0.01; done
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/quota-fail" ]; then
      printf 'synthetic-sensitive-quota-error\\n' >&2
      exit 9
    fi
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/quota-invalid" ]; then
      printf '{"diagnostic":"synthetic-sensitive-quota-output"}\\n'
    elif [ "$quota_alt" = "1" ]; then
      printf '{"email":"hidden@example.test","tariff_quota":{"available":"18.50","maximum":"20.00"},"top_up_quota":{"available":"99.00"},"diagnostic":"synthetic-sensitive-quota-output"}\\n'
    else
      printf '{"email":"hidden@example.test","tariff_quota":{"available":"19.92","maximum":"20.00"},"top_up_quota":{"available":"99.00"},"diagnostic":"synthetic-sensitive-quota-output"}\\n'
    fi
    ;;
  agents)
    [ "$3" = "pi" ]
    case "$2" in
      add)
        if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/add-fail" ]; then
          printf 'synthetic-sensitive-child-output\\n' >&2
          exit 9
        fi
        while [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/add-wait" ]; do sleep 0.01; done
        mkdir -p "$HOME/.pi/agent/extensions"
        cp "$THINKRAIL_CENTRAL_TEST_EXTENSION_SOURCE" "$HOME/.pi/agent/extensions/jetbrains-central.ts"
        ;;
      remove)
        rm -f "$HOME/.pi/agent/extensions/jetbrains-central.ts"
        ;;
      *)
        exit 8
        ;;
    esac
    ;;
  update)
    rm -f "$THINKRAIL_CENTRAL_TEST_CONTROL/outdated"
    ;;
  gateway)
    [ "$2" = "start" ]
    [ "$3" = "--ensure-updated" ]
    if [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/proxy-start-fail" ]; then exit 9; fi
    while [ -f "$THINKRAIL_CENTRAL_TEST_CONTROL/proxy-start-wait" ]; do sleep 0.01; done
    if [ ! -f "$THINKRAIL_CENTRAL_TEST_CONTROL/proxy-stays-stopped" ]; then
      rm -f "$THINKRAIL_CENTRAL_TEST_CONTROL/proxy-stopped"
    fi
    ;;
  login)
    ;;
  *)
    exit 8
    ;;
esac
`;

let root: string;
let home: string;
let agentDir: string;
let controlDir: string;
let logPath: string;
let extensionSource: string;
let artifactPath: string;
let priorEnv: Record<string, string | undefined>;

function control(name: string, present: boolean): void {
	const path = join(controlDir, name);
	if (present) writeFileSync(path, "1\n");
	else rmSync(path, { force: true });
}

function probeCount(): number {
	return commandLog().filter((invocation) => invocation === "status").length;
}

function commandLog(): string[] {
	if (!existsSync(logPath)) return [];
	return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean);
}

async function pollStatus(state: string): Promise<void> {
	for (let attempt = 0; attempt < 300; attempt += 1) {
		if ((await getJbcentralStatus()).state === state) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`Central status did not reach ${state}`);
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
	for (let attempt = 0; attempt < 300; attempt += 1) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("condition was not reached");
}

async function emptyRuntime(): Promise<ModelRuntime> {
	return ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
}

beforeEach(async () => {
	priorEnv = {
		HOME: process.env.HOME,
		PATH: process.env.PATH,
		PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
		PI_OFFLINE: process.env.PI_OFFLINE,
		THINKRAIL_CENTRAL_TEST_LOG: process.env.THINKRAIL_CENTRAL_TEST_LOG,
		THINKRAIL_CENTRAL_TEST_CONTROL: process.env.THINKRAIL_CENTRAL_TEST_CONTROL,
		THINKRAIL_CENTRAL_TEST_EXTENSION_SOURCE: process.env.THINKRAIL_CENTRAL_TEST_EXTENSION_SOURCE,
		THINKRAIL_DATA_DIR: process.env.THINKRAIL_DATA_DIR,
	};
	await resetJbcentralStateForTests();
	configurePiRuntimeFactory();
	configurePiRuntime(null);

	root = mkdtempSync(join(tmpdir(), "thinkrail-central-auth-"));
	home = join(root, "home");
	agentDir = join(root, "custom-agent");
	controlDir = join(root, "control");
	logPath = join(root, "air.log");
	extensionSource = join(root, "synthetic-central.ts");
	artifactPath = join(home, ".pi", "agent", "extensions", "jetbrains-central.ts");
	const binDir = join(root, "bin");
	mkdirSync(binDir, { recursive: true });
	mkdirSync(home, { recursive: true });
	mkdirSync(dirname(artifactPath), { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(controlDir, { recursive: true });
	writeFileSync(extensionSource, syntheticExtension("central-model"));
	writeFileSync(join(binDir, "air"), fakeAir);
	chmodSync(join(binDir, "air"), 0o755);

	process.env.HOME = home;
	process.env.PATH = `${binDir}:${priorEnv.PATH ?? ""}`;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	process.env.THINKRAIL_CENTRAL_TEST_LOG = logPath;
	process.env.THINKRAIL_CENTRAL_TEST_CONTROL = controlDir;
	process.env.THINKRAIL_CENTRAL_TEST_EXTENSION_SOURCE = extensionSource;
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	resetConfigCache();
	setSessionManagerFactory(() => SessionManager.inMemory(root));
	await initializeJbcentralRuntime();
});

afterEach(async () => {
	disposeAllSessions();
	await resetJbcentralStateForTests();
	configurePiRuntimeFactory();
	configurePiRuntime(null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	for (const [name, value] of Object.entries(priorEnv)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	resetConfigCache();
	rmSync(root, { recursive: true, force: true });
});

describe("watched native Central runtime", () => {
	test("connect loads the global opaque artifact with a custom PI agent dir", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(existsSync(artifactPath)).toBe(true);
		expect((await getJbcentralStatus()).state).toBe("configured");
		expect((await listAvailableModels()).map((model) => model.id)).toContain("central-model");
		const report = await getProviderStatus();
		const anthropic = report.providers.find((provider) => provider.id === "anthropic");
		expect(anthropic).toBeDefined();
		if (!anthropic) throw new Error("synthetic Central anthropic provider missing");
		expect(anthropic).toMatchObject({ id: "anthropic", configured: true, kind: "central" });
		expect(anthropic.name).not.toBe("synthetic-sensitive-provider-name");
		expect(anthropic.detail).toBeUndefined();
		expect(anthropic.canLogout).toBeUndefined();
		expect(JSON.stringify(report)).not.toContain("synthetic-central.invalid");
		expect(JSON.stringify(report)).not.toContain("synthetic-proxy-key");
		expect(JSON.stringify(report)).not.toContain("synthetic-sensitive-provider-name");
		expect(report.providers.map((provider) => provider.id)).not.toContain("central-test");
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		const disconnectedAnthropic = (await getProviderStatus()).providers.find(
			(provider) => provider.id === "anthropic",
		);
		expect(disconnectedAnthropic).toBeDefined();
		expect(disconnectedAnthropic?.kind).not.toBe("central");
		expect(commandLog()).toContain("agents add pi");
	});

	test("quota is hidden until Central is healthy, then exposes only recurring numbers", async () => {
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toEqual({ state: "hidden" });
		expect(commandLog()).not.toContain("limit --json");

		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		const quota = await getJbcentralQuota({ maxAgeMs: 30_000 });
		expect(quota).toMatchObject({ state: "available", remaining: 19.92, total: 20 });
		expect(quota).toHaveProperty("observedAt");
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(1);
		expect(JSON.stringify(quota)).not.toContain("hidden@example.test");
		expect(JSON.stringify(quota)).not.toContain("synthetic-sensitive-quota-output");
	});

	test("quota cache and single-flight deduplicate readers while force refreshes", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		control("quota-wait", true);
		const first = getJbcentralQuota({ maxAgeMs: 30_000 });
		const second = getJbcentralQuota({ maxAgeMs: 30_000 });
		await waitFor(() => commandLog().includes("limit --json"));
		control("quota-wait", false);
		const [firstResult, secondResult] = await Promise.all([first, second]);
		expect(firstResult).toEqual(secondResult);
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(1);

		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toEqual(firstResult);
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(1);
		control("quota-alt", true);
		expect(await getJbcentralQuota({ maxAgeMs: 30_000, force: true })).toMatchObject({
			state: "available",
			remaining: 18.5,
			total: 20,
		});
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(2);
	});

	test("quota failure is unavailable before success and stale afterward", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		control("quota-fail", true);
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toEqual({ state: "unavailable" });
		control("quota-fail", false);
		const available = await getJbcentralQuota({ maxAgeMs: 30_000, force: true });
		expect(available).toMatchObject({ state: "available", remaining: 19.92, total: 20 });
		if (available.state !== "available") throw new Error("quota did not become available");

		control("quota-invalid", true);
		expect(await getJbcentralQuota({ maxAgeMs: 30_000, force: true })).toEqual({
			state: "stale",
			remaining: 19.92,
			total: 20,
			observedAt: available.observedAt,
		});
	});

	test("signed-out and stopped-proxy states hide quota without invoking it", async () => {
		const realNow = Date.now;
		let skew = 0;
		const clock = spyOn(Date, "now").mockImplementation(() => realNow() + skew);
		try {
			expect(await connectJbcentral()).toEqual({ outcome: "applied" });
			control("signed-out", true);
			skew += JBCENTRAL_STATUS_TTL_MS;
			await waitFor(async () => {
				const status = await getJbcentralStatus();
				return status.state === "configured" && status.signedOut;
			});
			const beforeSignedOut = commandLog().filter((line) => line === "limit --json").length;
			expect(await getJbcentralQuota({ maxAgeMs: 0, force: true })).toEqual({ state: "hidden" });
			expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(beforeSignedOut);

			control("signed-out", false);
			control("proxy-stopped", true);
			skew += JBCENTRAL_STATUS_TTL_MS;
			await waitFor(async () => {
				const status = await getJbcentralStatus();
				return status.state === "configured" && status.proxyStopped;
			});
			const beforeStopped = commandLog().filter((line) => line === "limit --json").length;
			expect(await getJbcentralQuota({ maxAgeMs: 0, force: true })).toEqual({ state: "hidden" });
			expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(beforeStopped);
		} finally {
			clock.mockRestore();
		}
	});

	test("disconnect invalidates quota freshness before a later reconnect", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toMatchObject({ remaining: 19.92 });
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toEqual({ state: "hidden" });
		control("quota-alt", true);
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toMatchObject({
			state: "available",
			remaining: 18.5,
		});
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(2);
	});

	test("a post-lifecycle read never joins an in-flight quota from the previous generation", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		control("quota-wait", true);
		const oldRead = getJbcentralQuota({ maxAgeMs: 30_000 });
		await waitFor(() => commandLog().includes("limit --json"));
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		control("quota-alt", true);
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		const versionReads = commandLog().filter((line) => line === "--version").length;
		const newRead = getJbcentralQuota({ maxAgeMs: 30_000 });
		await waitFor(() => commandLog().filter((line) => line === "--version").length > versionReads);
		await new Promise((resolve) => setTimeout(resolve, 20));
		control("quota-wait", false);

		expect(await oldRead).toMatchObject({ state: "available", remaining: 19.92 });
		expect(await newRead).toMatchObject({ state: "available", remaining: 18.5 });
		expect(commandLog().filter((line) => line === "limit --json")).toHaveLength(2);
	});

	test("a Central lifecycle change prevents an old account balance becoming stale fallback", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toMatchObject({
			state: "available",
			remaining: 19.92,
		});
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		control("quota-fail", true);
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralQuota({ maxAgeMs: 30_000 })).toEqual({ state: "unavailable" });
	});

	test("disconnect affects new work while an existing Central chat keeps its generation", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		const centralModel = (await listAvailableModels()).find(
			(model) => model.id === "central-model",
		);
		if (!centralModel) throw new Error("synthetic Central model missing");
		const session = await createSession({
			cwd: root,
			workspaceId: "workspace-existing",
			model: centralModel,
		});

		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		expect((await getJbcentralStatus()).state).toBe("supported");
		expect((await listAvailableModels()).map((model) => model.id)).not.toContain("central-model");
		const hydrated = await getSessionMessages(session.sessionId, "workspace-existing", root);
		expect(hydrated.summary.model).toMatchObject({
			provider: "central-test",
			id: "central-model",
		});
	});

	test("watches external add, replacement, and remove", async () => {
		mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
		writeFileSync(artifactPath, syntheticExtension("external-one"));
		await pollStatus("configured");
		expect((await listAvailableModels()).map((model) => model.id)).toContain("external-one");

		writeFileSync(artifactPath, syntheticExtension("external-two"));
		await waitFor(async () =>
			(await listAvailableModels()).some((model) => model.id === "external-two"),
		);
		expect((await listAvailableModels()).map((model) => model.id)).not.toContain("external-one");

		rmSync(artifactPath);
		await pollStatus("supported");
		expect((await listAvailableModels()).map((model) => model.id)).not.toContain("external-two");
	});

	test("rejects a stale candidate when the watched artifact changes again", async () => {
		const stale = await emptyRuntime();
		const newest = await emptyRuntime();
		let releaseFirst: (() => void) | undefined;
		const firstRelease = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let reportFirst: (() => void) | undefined;
		const firstStarted = new Promise<void>((resolve) => {
			reportFirst = resolve;
		});
		let calls = 0;
		configurePiRuntimeFactory(async () => {
			calls += 1;
			if (calls === 1) {
				reportFirst?.();
				await firstRelease;
				return stale;
			}
			return newest;
		});

		mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
		writeFileSync(artifactPath, syntheticExtension("stale"));
		await firstStarted;
		expect((await getJbcentralStatus()).state).toBe("configuring");
		writeFileSync(artifactPath, syntheticExtension("newest"));
		releaseFirst?.();
		await waitFor(() => usePiRuntime((runtime) => runtime === newest));
		expect((await getJbcentralStatus()).state).toBe("configured");
		expect(await usePiRuntime((runtime) => runtime === stale)).toBe(false);
	});

	test("starts a rebuild while artifact invalidations continue without a quiet window", async () => {
		const candidate = await emptyRuntime();
		const release = Promise.withResolvers<void>();
		let started = false;
		let writes = 0;
		configurePiRuntimeFactory(async () => {
			started = true;
			await release.promise;
			return candidate;
		});
		const write = () => {
			writes += 1;
			writeFileSync(artifactPath, syntheticExtension(`changing-${writes}`));
		};
		const timer = setInterval(write, 10);
		try {
			write();
			await waitFor(() => started);
			expect(writes).toBeGreaterThan(1);
			expect((await getJbcentralStatus()).state).toBe("configuring");
		} finally {
			clearInterval(timer);
			release.resolve();
			await resetJbcentralStateForTests();
		}
	});

	test("settles a continuously superseded rebuild and recovers without activating stale candidates", async () => {
		const current = await getPiRuntimeGeneration();
		const stale = await emptyRuntime();
		const newest = await emptyRuntime();
		const activation = spyOn(await import("../agent"), "activatePiRuntimeGeneration");
		const releaseRecovery = Promise.withResolvers<void>();
		let invalidations = 0;
		let attempts = 0;
		let preparing = 0;
		let maxPreparing = 0;
		const retryStates: string[] = [];
		let stopping = false;
		let recoveryStarted = false;
		setJbcentralChangedPublisher(() => {
			invalidations += 1;
		});
		configurePiRuntimeFactory(async () => {
			attempts += 1;
			preparing += 1;
			maxPreparing = Math.max(maxPreparing, preparing);
			try {
				if (attempts <= 6) {
					if (attempts > 3) retryStates.push((await getJbcentralStatus()).state);
					const before = invalidations;
					writeFileSync(artifactPath, syntheticExtension(`superseded-${attempts}`));
					await waitFor(() => stopping || invalidations > before);
					return stale;
				}
				if (!recoveryStarted) {
					recoveryStarted = true;
					await releaseRecovery.promise;
					return stale;
				}
				return newest;
			} finally {
				preparing -= 1;
			}
		});

		try {
			const request = disconnectJbcentral();
			let result: Awaited<typeof request> | undefined;
			void request.then((value) => {
				result = value;
			});
			await waitFor(() => result !== undefined);
			expect(result).toEqual({ outcome: "failed", reason: "candidate-failed" });
			expect(attempts).toBe(3);
			expect(await getPiRuntimeGeneration()).toBe(current);
			expect(activation).not.toHaveBeenCalled();
			expect(await getJbcentralStatus()).toMatchObject({
				state: "load-failed",
				configured: true,
			});

			await waitFor(() => recoveryStarted);
			expect(attempts).toBe(7);
			expect(retryStates).toEqual(["load-failed", "load-failed", "load-failed"]);
			expect(await getJbcentralStatus()).toMatchObject({
				state: "load-failed",
				configured: true,
			});
			const beforeRemoval = invalidations;
			rmSync(artifactPath);
			await waitFor(() => invalidations > beforeRemoval);
			expect(await getJbcentralStatus()).toMatchObject({
				state: "load-failed",
				configured: false,
			});
			expect(activation).not.toHaveBeenCalled();

			releaseRecovery.resolve();
			await pollStatus("supported");
			const generation = await getPiRuntimeGeneration();
			expect(generation.runtime).toBe(newest);
			expect(generation.additionalExtensionPaths).toEqual([]);
			expect(activation).toHaveBeenCalled();
			for (const [activated] of activation.mock.calls) {
				expect(activated.runtime).toBe(newest);
				expect(activated.additionalExtensionPaths).toEqual([]);
			}
			expect(maxPreparing).toBe(1);
		} finally {
			stopping = true;
			releaseRecovery.resolve();
			await resetJbcentralStateForTests();
			activation.mockRestore();
		}
	});
	test("an explicit retry replaces load-failed with configuring until its candidate settles", async () => {
		configurePiRuntimeFactory(async () => {
			throw new Error("synthetic-private-plain-runtime-diagnostic");
		});
		expect(await disconnectJbcentral()).toEqual({
			outcome: "failed",
			reason: "candidate-failed",
		});
		expect((await getJbcentralStatus()).state).toBe("load-failed");

		const candidate = await emptyRuntime();
		const release = Promise.withResolvers<void>();
		let started = false;
		configurePiRuntimeFactory(async () => {
			started = true;
			await release.promise;
			return candidate;
		});
		try {
			const retry = disconnectJbcentral();
			await waitFor(() => started);
			expect(await getJbcentralStatus()).toEqual({
				state: "configuring",
				action: "disconnect",
			});
			release.resolve();
			expect(await retry).toEqual({ outcome: "applied" });
			expect((await getJbcentralStatus()).state).toBe("supported");
		} finally {
			release.resolve();
			await resetJbcentralStateForTests();
		}
	});
	test("retains the current runtime on candidate failure and Disconnect repairs it", async () => {
		const current = await usePiRuntime((runtime) => runtime);
		configurePiRuntimeFactory(async () => {
			throw new Error("synthetic-private-loader-diagnostic");
		});
		mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
		writeFileSync(artifactPath, syntheticExtension("broken-candidate"));
		await pollStatus("load-failed");
		expect(await usePiRuntime((runtime) => runtime === current)).toBe(true);
		expect(await getJbcentralStatus()).toEqual({
			state: "load-failed",
			configured: true,
			reason: "candidate-failed",
		});

		configurePiRuntimeFactory();
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		expect((await getJbcentralStatus()).state).toBe("supported");
	});

	test("retries a failed plain candidate after Central itself disappears", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		configurePiRuntimeFactory(async () => {
			throw new Error("synthetic-private-plain-runtime-diagnostic");
		});
		expect(await disconnectJbcentral()).toEqual({
			outcome: "failed",
			reason: "candidate-failed",
		});
		await pollStatus("load-failed");
		expect(await getJbcentralStatus()).toMatchObject({
			state: "load-failed",
			configured: false,
		});

		configurePiRuntimeFactory();
		process.env.PATH = "";
		expect(await disconnectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralStatus()).toEqual({ state: "absent" });
	});

	test("falls back to a plain runtime when the configured extension fails at boot", async () => {
		await resetJbcentralStateForTests();
		configurePiRuntime(null);
		mkdirSync(join(home, ".pi", "agent", "extensions"), { recursive: true });
		writeFileSync(artifactPath, "this is not valid TypeScript {{{");

		await initializeJbcentralRuntime();
		expect(await getJbcentralStatus()).toMatchObject({
			state: "load-failed",
			configured: true,
			reason: "candidate-failed",
		});
		expect(Array.isArray(await listAvailableModels())).toBe(true);
	});

	test("single-flights in-app actions and publishes closed invalidations", async () => {
		control("add-wait", true);
		let invalidations = 0;
		setJbcentralChangedPublisher(() => {
			invalidations += 1;
		});
		const first = connectJbcentral();
		const second = connectJbcentral();
		expect(first).toBe(second);
		await waitFor(() => commandLog().includes("agents add pi"));
		control("add-wait", false);
		expect(await first).toEqual({ outcome: "applied" });
		expect(commandLog().filter((line) => line === "agents add pi")).toHaveLength(1);
		expect(invalidations).toBeGreaterThan(0);
	});

	test("regenerates an existing artifact after updating Central", async () => {
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		control("outdated", true);
		expect(await updateJbcentral()).toEqual({ outcome: "applied" });
		const actions = commandLog().filter((invocation) => invocation !== "--version");
		expect(actions.slice(-2)).toEqual(["update --install", "agents add pi"]);
		expect((await getJbcentralStatus()).state).toBe("configured");
	});

	test("reports a signed-out Central off the read path, without exposing the probe's output", async () => {
		control("signed-out", true);
		expect(await getJbcentralStatus()).toEqual({
			state: "supported",
			version: "3.2.0",
			signedOut: false,
		});
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "supported" && status.signedOut;
		});
		expect(commandLog()).toContain("status");
		expect(JSON.stringify(await getJbcentralStatus())).not.toContain(
			"synthetic-sensitive-child-output",
		);

		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect(await getJbcentralStatus()).toEqual({
			state: "configured",
			version: "3.2.0",
			signedOut: true,
			proxyStopped: false,
		});
	});

	test("reports and starts a positively stopped proxy without rebuilding the runtime", async () => {
		control("proxy-stopped", true);
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "configured" && status.proxyStopped;
		});
		const runtime = await usePiRuntime((current) => current);

		expect(await startProxyJbcentral()).toEqual({ outcome: "applied" });
		expect(commandLog()).toContain("gateway start --ensure-updated");
		expect(await getJbcentralStatus()).toEqual({
			state: "configured",
			version: "3.2.0",
			signedOut: false,
			proxyStopped: false,
		});
		expect(await usePiRuntime((current) => current === runtime)).toBe(true);
	});

	test("keeps Start proxy single-flighted and closed when the proxy remains stopped", async () => {
		control("proxy-stopped", true);
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		control("proxy-start-wait", true);
		control("proxy-stays-stopped", true);
		const first = startProxyJbcentral();
		const second = startProxyJbcentral();
		expect(first).toBe(second);
		await waitFor(() => commandLog().includes("gateway start --ensure-updated"));
		control("proxy-start-wait", false);
		expect(await first).toEqual({ outcome: "failed", reason: "central-action-failed" });
		expect(commandLog().filter((line) => line === "gateway start --ensure-updated")).toHaveLength(
			1,
		);
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "configured" && status.proxyStopped;
		});
	});

	test("collapses a burst of status reads into a single status probe", async () => {
		await getJbcentralStatus();
		await waitFor(() => probeCount() >= 1);
		const settled = probeCount();
		for (let read = 0; read < 6; read += 1) await getJbcentralStatus();
		expect(probeCount()).toBe(settled);
	});

	test("never probes Central status while an action or rebuild is in flight", async () => {
		await getJbcentralStatus();
		await waitFor(() => probeCount() >= 1);
		expect(await jbcentralLogin()).toEqual({ outcome: "launched" });

		control("add-wait", true);
		const connect = connectJbcentral();
		await waitFor(() => commandLog().includes("agents add pi"));
		const duringAction = probeCount();
		for (let poll = 0; poll < 6; poll += 1) {
			expect((await getJbcentralStatus()).state).toBe("configuring");
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		expect(probeCount()).toBe(duringAction);

		control("add-wait", false);
		expect(await connect).toEqual({ outcome: "applied" });
		await waitFor(async () => {
			await getJbcentralStatus();
			return probeCount() > duringAction;
		});
	});

	test("an invalidation that overtakes an in-flight probe discards its answer", async () => {
		control("status-wait", true);
		control("signed-out", true);
		await getJbcentralStatus();
		await waitFor(() => probeCount() >= 1);

		control("signed-out", false);
		expect(await jbcentralLogin()).toEqual({ outcome: "launched" });
		control("status-wait", false);

		const started = Date.now();
		let reprobed = false;
		while (Date.now() - started < 1_500) {
			await getJbcentralStatus();
			if (probeCount() >= 2) {
				reprobed = true;
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(reprobed).toBe(true);
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "supported" && !status.signedOut;
		});
	});

	test("launching sign-in invalidates the cached verdict so the next read re-probes", async () => {
		control("signed-out", true);
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "supported" && status.signedOut;
		});
		const probes = probeCount();

		control("signed-out", false);
		expect(await jbcentralLogin()).toEqual({ outcome: "launched" });
		await waitFor(async () => {
			const status = await getJbcentralStatus();
			return status.state === "supported" && !status.signedOut;
		});
		expect(probeCount()).toBeGreaterThan(probes);
	});

	test("treats a version above the minimum as supported", async () => {
		control("newer", true);
		expect((await getJbcentralStatus()).state).toBe("supported");
		expect(await connectJbcentral()).toEqual({ outcome: "applied" });
		expect((await getJbcentralStatus()).state).toBe("configured");
	});

	test("keeps version/login/update outcomes closed", async () => {
		control("malformed", true);
		expect(await jbcentralLogin()).toEqual({ outcome: "failed", reason: "unsupported-version" });
		expect(await updateJbcentral()).toEqual({ outcome: "failed", reason: "unsupported-version" });
		control("malformed", false);
		control("outdated", true);
		expect(await updateJbcentral()).toEqual({ outcome: "applied" });
		expect(commandLog()).toContain("update --install");

		control("add-fail", true);
		const failed = await connectJbcentral();
		expect(failed).toEqual({ outcome: "failed", reason: "central-action-failed" });
		expect(JSON.stringify(failed)).not.toContain("synthetic-sensitive-child-output");
	});
});

describe("user extensions beside the Central artifact", () => {
	async function reboot(): Promise<void> {
		await resetJbcentralStateForTests();
		configurePiRuntime(null);
		await initializeJbcentralRuntime();
	}

	// macOS FSEvents can deliver a write made just before a watch is armed to that watch.
	async function writeArtifactSettled(source: string): Promise<void> {
		const seen = Promise.withResolvers<void>();
		const probe = watch(dirname(artifactPath), (_event, entry) => {
			if (entry === basename(artifactPath)) seen.resolve();
		});
		try {
			writeFileSync(artifactPath, source);
			await seen.promise;
		} finally {
			probe.close();
		}
	}

	function expectNoCentralLeak(report: Awaited<ReturnType<typeof getProviderStatus>>): void {
		expect(report.providers.map((provider) => provider.id)).not.toContain("central-test");
		expect(JSON.stringify(report)).not.toContain("synthetic-sensitive-provider-name");
		expect(JSON.stringify(report)).not.toContain("synthetic-central.invalid");
	}

	test("a provider registered by a user extension is a provider.status row from boot", async () => {
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		writeFileSync(
			join(agentDir, "extensions", "status-provider.ts"),
			fixtureProviderExtensionSource("status-ext"),
		);
		await reboot();
		expect((await getProviderStatus()).providers).toContainEqual(
			expect.objectContaining({ id: "status-ext", name: "status-ext name", configured: true }),
		);
	});

	test("a leftover artifact in the standard agent dir never loads while the CLI is absent", async () => {
		process.env.PI_CODING_AGENT_DIR = dirname(dirname(artifactPath));
		process.env.PATH = "";
		await writeArtifactSettled(syntheticExtension("leftover-model"));
		const runs = centralArtifactRuns();
		await reboot();
		expect(await getJbcentralStatus()).toEqual({ state: "absent" });
		expect(centralArtifactRuns()).toBe(runs);
		expect((await listAvailableModels()).map((model) => model.id)).not.toContain("leftover-model");
		expectNoCentralLeak(await getProviderStatus());
	});

	test("a configured artifact in the standard agent dir runs once per generation, only as Central", async () => {
		process.env.PI_CODING_AGENT_DIR = dirname(dirname(artifactPath));
		await writeArtifactSettled(syntheticExtension("central-model"));
		const runs = centralArtifactRuns();
		await reboot();
		expect((await getJbcentralStatus()).state).toBe("configured");
		expect(centralArtifactRuns()).toBe(runs + 1);
		const report = await getProviderStatus();
		expect(report.providers.find((provider) => provider.id === "anthropic")?.kind).toBe("central");
		expectNoCentralLeak(report);
	});

	test("installed extensions loading at host start run neither the artifact nor a user extension again", async () => {
		process.env.PI_CODING_AGENT_DIR = dirname(dirname(artifactPath));
		writeFileSync(
			join(dirname(artifactPath), "user-provider.ts"),
			fixtureProviderExtensionSource("beside-central"),
		);
		await writeArtifactSettled(syntheticExtension("central-model"));
		await reboot();
		const generation = await getPiRuntimeGeneration();
		const centralRuns = centralArtifactRuns();
		const userRuns = fixtureProviderExtensionRuns("beside-central");
		expect(userRuns).toBeGreaterThan(0);
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		let changes = 0;
		const start = async (): Promise<() => void> => {
			const stop = startInstalledExtensions({
				dataDir,
				onChange: () => {
					changes += 1;
					refreshInstalledExtensions();
				},
			});
			await installedExtensions()?.reconcile();
			return stop;
		};

		(await start())();
		expect(changes).toBe(0);

		const folder = writeExtension(join(root, "installed-ext"), { name: "installed-ext" });
		writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [folder] }));
		const stop = await start();
		try {
			expect(serverExtensions().map((entry) => entry.extension.name)).toContain("installed-ext");
			expect(changes).toBe(1);
		} finally {
			stop();
		}
		expect(await getPiRuntimeGeneration()).toBe(generation);
		expect(centralArtifactRuns()).toBe(centralRuns);
		expect(fixtureProviderExtensionRuns("beside-central")).toBe(userRuns);
	});

	test("the plain boot fallback never re-runs a failed artifact as a user extension", async () => {
		process.env.PI_CODING_AGENT_DIR = dirname(dirname(artifactPath));
		await writeArtifactSettled(syntheticExtension("failed-model", { fails: true }));
		const runs = centralArtifactRuns();
		await reboot();
		expect(await getJbcentralStatus()).toMatchObject({ state: "load-failed", configured: true });
		expect(centralArtifactRuns()).toBe(runs + 1);
		expect((await listAvailableModels()).map((model) => model.id)).not.toContain("failed-model");
		expectNoCentralLeak(await getProviderStatus());
	});
});
