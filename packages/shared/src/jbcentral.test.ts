import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	inspectJbcentral,
	type JbcentralAdapterDependencies,
	jbcentralExtensionPath,
	jbcentralInstall,
	launchJbcentralLogin,
	MINIMUM_AIR_VERSION,
	parseJbcentralStatusObservation,
	probeJbcentralStatus,
	readJbcentralQuota,
	readJbcentralVersion,
	resolveJbcentralBin,
	runJbcentralAction,
	watchJbcentralArtifact,
} from "./jbcentral";

const posix = test.skipIf(process.platform === "win32");

const AIR_BIN = "/opt/air/bin/air";
const LOCAL_AIR = "/users/test/.local/bin/air";
const AIR_VERSION_OUTPUT = "air 3.2.0 (commit: 0000000, built: 2026-12-11T00:00:00Z)\n";
const POSIT_AIR_OUTPUT = "air 0.13.0\n";

type Run = NonNullable<JbcentralAdapterDependencies["run"]>;
type RunResult = Awaited<ReturnType<Run>>;

function exited(stdout: string, exitCode = 0): RunResult {
	return { outcome: "exited", exitCode, stdout };
}

const answersVersion: Run = async () => exited(AIR_VERSION_OUTPUT);

function inspectionDeps(
	overrides: JbcentralAdapterDependencies = {},
): JbcentralAdapterDependencies {
	return {
		env: { HOME: "/users/test", USERPROFILE: "/users/test", PATH: "/opt/air/bin" },
		which: () => AIR_BIN,
		exists: () => false,
		...overrides,
	};
}

function adapterDeps(overrides: JbcentralAdapterDependencies = {}): JbcentralAdapterDependencies {
	const run = overrides.run;
	return inspectionDeps({
		...overrides,
		run: async (request) =>
			request.argv[1] === "--version"
				? exited(AIR_VERSION_OUTPUT)
				: run
					? run(request)
					: exited(""),
	});
}

describe("Central version inspection", () => {
	test("identifies JetBrains Air by its version line and keeps only the numeric version", () => {
		expect(readJbcentralVersion(AIR_VERSION_OUTPUT)).toEqual({
			kind: "jetbrains",
			version: { major: 3, minor: 2, patch: 0, text: "3.2.0" },
		});
		expect(
			readJbcentralVersion("air 3.2.1-alpha.950 (commit: abcdef1, built: 2026-12-12T00:00:00Z)"),
		).toEqual({ kind: "jetbrains", version: { major: 3, minor: 2, patch: 1, text: "3.2.1" } });
		expect(readJbcentralVersion("air 3.2.1+build.7 (commit: abcdef1, built: x)")).toEqual({
			kind: "jetbrains",
			version: { major: 3, minor: 2, patch: 1, text: "3.2.1" },
		});
		expect(readJbcentralVersion("air dev (commit: abcdef1, built: x)")).toEqual({
			kind: "jetbrains",
			version: null,
		});
		for (const foreign of [
			POSIT_AIR_OUTPUT,
			"3.2.0",
			"air 3.2.0",
			"prefix air 3.2.0 (commit: abcdef1, built: x)",
			"central 2.13.0 (commit: abcdef1, built: x)",
			"  __    _   ___\n / /\\  | | | |_)\n/_/--\\ |_| |_| \\_ v1.67.6, built with Go go1.25.0",
		]) {
			expect(readJbcentralVersion(foreign)).toEqual({ kind: "unrelated" });
		}
	});

	posix("accepts the minimum version and reports artifact presence", async () => {
		const requests: string[][] = [];
		const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
		const deps = inspectionDeps({
			exists: (path) => path === extensionPath,
			run: async (request) => {
				requests.push([...request.argv]);
				return exited(`air ${MINIMUM_AIR_VERSION} (commit: 0000000, built: synthetic)`);
			},
		});
		expect(await inspectJbcentral(deps)).toEqual({
			executablePath: AIR_BIN,
			extensionPath,
			artifactExists: true,
			status: { state: "supported", version: "3.0.0", configured: true },
		});
		expect(requests).toEqual([[AIR_BIN, "--version"]]);
	});

	posix(
		"classifies below-minimum, newer, prerelease, malformed, absent, and failed probes without raw output",
		async () => {
			const installedOnly = { which: () => null, exists: (path: string) => path === LOCAL_AIR };
			async function inspectOutput(stdout: string, exitCode = 0) {
				return inspectJbcentral(
					inspectionDeps({ ...installedOnly, run: async () => exited(stdout, exitCode) }),
				);
			}

			expect((await inspectOutput("air 2.99.0 (commit: 0000000, built: x)")).status).toEqual({
				state: "outdated",
				version: "2.99.0",
			});
			expect((await inspectOutput("air 3.4.0 (commit: 0000000, built: x)")).status).toEqual({
				state: "supported",
				version: "3.4.0",
				configured: false,
			});
			expect(
				(await inspectOutput("air 3.2.1-alpha.950 (commit: 0000000, built: x)")).status,
			).toEqual({ state: "supported", version: "3.2.1", configured: false });
			expect((await inspectOutput("air 3.0.0-alpha.3 (commit: 0000000, built: x)")).status).toEqual(
				{ state: "supported", version: "3.0.0", configured: false },
			);
			const secretOutput = "synthetic-sensitive-version-output";
			const malformed = await inspectOutput(`air ${secretOutput} (commit: 0000000, built: x)`);
			expect(malformed.status).toEqual({ state: "malformed-version" });
			expect(JSON.stringify(malformed)).not.toContain(secretOutput);
			expect((await inspectOutput(secretOutput, 2)).status).toEqual({
				state: "probe-failed",
				reason: "nonzero-exit",
			});
			expect(
				await inspectJbcentral(inspectionDeps({ which: () => null, exists: () => false })),
			).toEqual({
				executablePath: null,
				extensionPath: "/users/test/.pi/agent/extensions/jetbrains-central.ts",
				artifactExists: false,
				status: { state: "absent" },
			});
			expect(
				(
					await inspectJbcentral(
						inspectionDeps({ ...installedOnly, run: async () => ({ outcome: "timed-out" }) }),
					)
				).status,
			).toEqual({ state: "probe-failed", reason: "timed-out" });
			expect(
				(
					await inspectJbcentral(
						inspectionDeps({
							...installedOnly,
							run: async () => {
								throw new Error(secretOutput);
							},
						}),
					)
				).status,
			).toEqual({ state: "probe-failed", reason: "launch-failed" });
		},
	);
});

describe("another product's air on PATH", () => {
	const localExists = (path: string) => path === LOCAL_AIR;

	function hostWith(onPath: (request: Parameters<Run>[0]) => RunResult) {
		const requests: string[][] = [];
		const deps = inspectionDeps({
			exists: localExists,
			run: async (request) => {
				requests.push([...request.argv]);
				if (request.argv[0] === AIR_BIN) return onPath(request);
				return request.argv[1] === "--version" ? exited(AIR_VERSION_OUTPUT) : exited("");
			},
		});
		return { deps, requests };
	}

	posix("falls back to the installed JetBrains Air and sends it every later command", async () => {
		const { deps, requests } = hostWith(() => exited(POSIT_AIR_OUTPUT));
		expect(await inspectJbcentral(deps)).toMatchObject({
			executablePath: LOCAL_AIR,
			status: { state: "supported", version: "3.2.0" },
		});
		expect(await resolveJbcentralBin(deps)).toBe(LOCAL_AIR);
		await probeJbcentralStatus(deps);
		await readJbcentralQuota(deps);
		await runJbcentralAction("update", deps);
		const commands = requests.filter((argv) => argv[1] !== "--version");
		expect(commands).toEqual([
			[LOCAL_AIR, "status"],
			[LOCAL_AIR, "limit", "--json"],
			[LOCAL_AIR, "update", "--install"],
		]);
	});

	posix("a failing foreign air does not hide the installed JetBrains Air", async () => {
		const { deps } = hostWith(() => exited("", 2));
		expect(await inspectJbcentral(deps)).toMatchObject({
			executablePath: LOCAL_AIR,
			status: { state: "supported" },
		});
	});

	posix("a failing air elsewhere on PATH with a free install path reads as absent", async () => {
		const deps = inspectionDeps({ run: async () => exited("", 2) });
		expect((await inspectJbcentral(deps)).status).toEqual({ state: "absent" });
	});

	posix("a failing air at the install path stays an unverifiable probe", async () => {
		const deps = inspectionDeps({
			which: () => null,
			exists: (path) => path === LOCAL_AIR,
			run: async () => exited("", 2),
		});
		expect(await inspectJbcentral(deps)).toMatchObject({
			executablePath: LOCAL_AIR,
			status: { state: "probe-failed", reason: "nonzero-exit" },
		});
	});

	posix("only a foreign air reads as absent and is never offered an update", async () => {
		const requests: string[][] = [];
		const deps = inspectionDeps({
			run: async (request) => {
				requests.push([...request.argv]);
				return exited(POSIT_AIR_OUTPUT);
			},
		});
		expect((await inspectJbcentral(deps)).status).toEqual({ state: "absent" });
		expect(await runJbcentralAction("update", deps)).toEqual({
			outcome: "failed",
			reason: "not-installed",
		});
		expect(requests.every((argv) => argv[1] === "--version")).toBe(true);
	});
});

describe("Central status observation", () => {
	const ESC = String.fromCharCode(27);
	const statusRow = (label: string, value: string) =>
		`${ESC}[38;2;46;125;50m⣿${ESC}[m ${ESC}[1m${label.padEnd(10)}${ESC}[m ${ESC}[1;38;2;46;125;50m${value}${ESC}[m`;
	const authRow = (value: string) => statusRow("Auth", value);
	const proxyRow = (value: string) => statusRow("Proxy", value);
	const parseAuth = (output: string) => parseJbcentralStatusObservation(output).auth;

	test("trusts only the signed-out marker, and answers unknown when the row is absent", () => {
		expect(parseAuth(authRow("not connected"))).toBe("signed-out");
		for (const value of [
			"JetBrains Team",
			"logged in (AI Pro)",
			"managed by Example Corp · https://central.example.invalid",
			"connected to production",
			"JetBrains Team (session expired)",
		]) {
			expect(parseAuth(authRow(value))).toBe("connected");
		}
		expect(parseAuth("⚠ Authentication can't be refreshed — run air logout")).toBe("unknown");
		expect(parseAuth("")).toBe("unknown");
		expect(parseAuth("synthetic unrelated output")).toBe("unknown");
	});

	test("trusts only the exact stopped proxy marker", () => {
		expect(parseJbcentralStatusObservation(proxyRow("stopped"))).toEqual({
			auth: "unknown",
			proxy: "stopped",
		});
		for (const value of ["running", "running on port 19516", "starting", "stopped unexpectedly"]) {
			expect(parseJbcentralStatusObservation(proxyRow(value)).proxy).toBe("unknown");
		}
		expect(parseJbcentralStatusObservation("Proxy health unavailable").proxy).toBe("unknown");
	});

	test("reads auth and proxy from one full styled status block", async () => {
		const block = [
			authRow("not connected"),
			proxyRow("stopped"),
			statusRow("Version", "1.7.0"),
			"",
			"Agents",
			`${ESC}[38;2;198;40;40m⠤${ESC}[m ${ESC}[1mPi${ESC}[m installed · not wired`,
		].join("\n");
		const requests: Array<{ argv: readonly string[]; timeoutMs: number }> = [];
		const observation = await probeJbcentralStatus(
			adapterDeps({
				run: async (request) => {
					requests.push({ argv: request.argv, timeoutMs: request.timeoutMs });
					return { outcome: "exited", exitCode: 0, stdout: block };
				},
			}),
		);
		expect(observation).toEqual({ auth: "signed-out", proxy: "stopped" });
		expect(requests).toEqual([{ argv: [AIR_BIN, "status"], timeoutMs: 15_000 }]);
	});

	test("never turns a failed probe into a recovery demand", async () => {
		const secret = "synthetic-sensitive-status-output";
		const failures: JbcentralAdapterDependencies[] = [
			adapterDeps({ which: () => null, exists: () => false }),
			adapterDeps({ run: async () => ({ outcome: "timed-out" }) }),
			adapterDeps({ run: async () => ({ outcome: "output-too-large" }) }),
			adapterDeps({ run: async () => ({ outcome: "exited", exitCode: 3, stdout: secret }) }),
			adapterDeps({
				run: async () => {
					throw new Error(secret);
				},
			}),
		];
		for (const deps of failures) {
			expect(await probeJbcentralStatus(deps)).toEqual({ auth: "unknown", proxy: "unknown" });
		}
	});
});

describe("Central quota read", () => {
	test("runs structured quota through the absolute executable and returns only recurring numbers", async () => {
		const requests: Array<{
			argv: readonly string[];
			captureStdout: boolean;
			timeoutMs: number;
			maxStdoutBytes: number;
		}> = [];
		const sensitive = {
			email: "owner@example.test",
			license_name: "Synthetic Plan",
			analytics_url: "https://example.test/SYNTHETIC_QUOTA_SENTINEL",
			managed: false,
			used_dollars: "0.08",
			max_dollars: "20.00",
			tariff_quota: { current: "0.08", maximum: "20.00", available: "19.92" },
			top_up_quota: { current: "1.00", maximum: "100.00", available: "99.00" },
			refill_last: 1_790_000_000_000,
			refill_next: 1_800_000_000_000,
		};
		const result = await readJbcentralQuota(
			adapterDeps({
				run: async (request) => {
					requests.push({
						argv: request.argv,
						captureStdout: request.captureStdout,
						timeoutMs: request.timeoutMs,
						maxStdoutBytes: request.maxStdoutBytes,
					});
					return { outcome: "exited", exitCode: 0, stdout: JSON.stringify(sensitive) };
				},
			}),
		);

		expect(result).toEqual({ outcome: "succeeded", remaining: 19.92, total: 20 });
		expect(requests).toEqual([
			{
				argv: [AIR_BIN, "limit", "--json"],
				captureStdout: true,
				timeoutMs: 15_000,
				maxStdoutBytes: 16_384,
			},
		]);
		expect(JSON.stringify(result)).not.toContain("owner@example.test");
		expect(JSON.stringify(result)).not.toContain("SYNTHETIC_QUOTA_SENTINEL");
		expect(JSON.stringify(result)).not.toContain("top_up_quota");
	});

	test("accepts numeric amounts and rejects malformed or non-finite recurring quota", async () => {
		async function read(stdout: string) {
			return readJbcentralQuota(
				adapterDeps({ run: async () => ({ outcome: "exited", exitCode: 0, stdout }) }),
			);
		}

		expect(await read('{"tariff_quota":{"available":0,"maximum":20}}')).toEqual({
			outcome: "succeeded",
			remaining: 0,
			total: 20,
		});
		for (const stdout of [
			"not json",
			"null",
			'{"tariffQuota":{"available":"19.92","maximum":"20"}}',
			'{"tariff_quota":{"available":"19.92"}}',
			'{"tariff_quota":{"available":"Infinity","maximum":"20"}}',
			'{"tariff_quota":{"available":"19 credits","maximum":"20"}}',
		]) {
			expect(await read(stdout)).toEqual({ outcome: "failed", reason: "invalid-output" });
		}
	});

	test("maps every process failure to a closed reason without child output", async () => {
		const secret = "SYNTHETIC_QUOTA_CHILD_OUTPUT";
		expect(await readJbcentralQuota(adapterDeps({ which: () => null }))).toEqual({
			outcome: "failed",
			reason: "not-installed",
		});
		for (const [result, reason] of [
			[{ outcome: "timed-out" }, "timed-out"],
			[{ outcome: "output-too-large" }, "output-too-large"],
			[{ outcome: "exited", exitCode: 7, stdout: secret }, "nonzero-exit"],
		] as const) {
			const read = await readJbcentralQuota(adapterDeps({ run: async () => result }));
			expect(read).toEqual({ outcome: "failed", reason });
			expect(JSON.stringify(read)).not.toContain(secret);
		}
		const thrown = await readJbcentralQuota(
			adapterDeps({
				run: async () => {
					throw new Error(secret);
				},
			}),
		);
		expect(thrown).toEqual({ outcome: "failed", reason: "launch-failed" });
		expect(JSON.stringify(thrown)).not.toContain(secret);
	});
});

describe("Central command adapter", () => {
	posix("runs only reviewed action argv through the absolute executable", async () => {
		const requests: Array<{
			argv: readonly string[];
			captureStdout: boolean;
			timeoutMs: number;
		}> = [];
		let artifactExists = false;
		const deps = adapterDeps({
			exists: (path) =>
				path === "/users/test/.pi/agent/extensions/jetbrains-central.ts" && artifactExists,
			run: async (request) => {
				requests.push({
					argv: request.argv,
					captureStdout: request.captureStdout,
					timeoutMs: request.timeoutMs,
				});
				if (request.argv[2] === "add") artifactExists = true;
				if (request.argv[2] === "remove") artifactExists = false;
				return { outcome: "exited", exitCode: 0, stdout: "discarded synthetic output" };
			},
		});

		expect(await runJbcentralAction("add", deps)).toEqual({ outcome: "succeeded" });
		expect(await runJbcentralAction("remove", deps)).toEqual({ outcome: "succeeded" });
		expect(await runJbcentralAction("update", deps)).toEqual({ outcome: "succeeded" });
		expect(requests.map(({ argv }) => argv)).toEqual([
			[AIR_BIN, "agents", "add", "pi"],
			[AIR_BIN, "agents", "remove", "pi"],
			[AIR_BIN, "update", "--install"],
		]);
		expect(requests.every(({ captureStdout }) => !captureStdout)).toBe(true);
		expect(requests[2]?.timeoutMs).toBeGreaterThan(requests[0]?.timeoutMs ?? 0);
	});

	test("starts the proxy through reviewed absolute argv and validates the stopped postcondition", async () => {
		const requests: Array<{ argv: readonly string[]; captureStdout: boolean }> = [];
		const run = async (
			request: Parameters<NonNullable<JbcentralAdapterDependencies["run"]>>[0],
		) => {
			requests.push({ argv: request.argv, captureStdout: request.captureStdout });
			const stdout = request.argv[1] === "status" ? "Auth JetBrains Team\nProxy running" : "";
			return { outcome: "exited" as const, exitCode: 0, stdout };
		};
		expect(await runJbcentralAction("start-proxy", adapterDeps({ run }))).toEqual({
			outcome: "succeeded",
			observation: { auth: "connected", proxy: "unknown" },
		});
		expect(requests).toEqual([
			{
				argv: [AIR_BIN, "gateway", "start", "--ensure-updated"],
				captureStdout: false,
			},
			{ argv: [AIR_BIN, "status"], captureStdout: true },
		]);

		expect(
			await runJbcentralAction(
				"start-proxy",
				adapterDeps({
					run: async (request) => ({
						outcome: "exited",
						exitCode: 0,
						stdout: request.argv[1] === "status" ? "Proxy stopped" : "",
					}),
				}),
			),
		).toEqual({ outcome: "failed", reason: "proxy-stopped" });
	});

	test("enforces add/remove artifact postconditions", async () => {
		const run = async () => ({ outcome: "exited" as const, exitCode: 0, stdout: "" });
		expect(await runJbcentralAction("add", adapterDeps({ exists: () => false, run }))).toEqual({
			outcome: "failed",
			reason: "artifact-missing",
		});
		expect(await runJbcentralAction("remove", adapterDeps({ exists: () => true, run }))).toEqual({
			outcome: "failed",
			reason: "artifact-present",
		});
	});

	test("returns closed generic process failures and discards raw command output", async () => {
		const rawOutput = "synthetic-private-child-output";
		const result = await runJbcentralAction(
			"add",
			adapterDeps({
				run: async () => ({ outcome: "exited", exitCode: 7, stdout: rawOutput }),
			}),
		);
		expect(result).toEqual({ outcome: "failed", reason: "nonzero-exit" });
		expect(JSON.stringify(result)).not.toContain(rawOutput);
		expect(
			await runJbcentralAction("add", adapterDeps({ which: () => null, exists: () => false })),
		).toEqual({ outcome: "failed", reason: "not-installed" });
		expect(
			await runJbcentralAction(
				"add",
				adapterDeps({
					run: async () => {
						throw new Error(rawOutput);
					},
				}),
			),
		).toEqual({ outcome: "failed", reason: "launch-failed" });
	});

	test("launches login detached with approved argv and a generic result", async () => {
		let argv: readonly string[] = [];
		expect(
			await launchJbcentralLogin(
				adapterDeps({
					launchDetached: (nextArgv) => {
						argv = nextArgv;
						return { exited: new Promise<number>(() => {}) };
					},
				}),
			),
		).toEqual({ outcome: "launched" });
		expect(argv).toEqual([AIR_BIN, "login"]);
		expect(
			await launchJbcentralLogin(
				adapterDeps({
					launchDetached: () => {
						throw new Error("synthetic-private-login-error");
					},
				}),
			),
		).toEqual({ outcome: "failed", reason: "launch-failed" });
	});

	test("a login that dies immediately is a failure, not a launch", async () => {
		for (const code of [1, 12, 127]) {
			expect(
				await launchJbcentralLogin(
					adapterDeps({ launchDetached: () => ({ exited: Promise.resolve(code) }) }),
				),
			).toEqual({ outcome: "failed", reason: "launch-failed" });
		}
		expect(
			await launchJbcentralLogin(
				adapterDeps({ launchDetached: () => ({ exited: Promise.resolve(0) }) }),
			),
		).toEqual({ outcome: "launched" });
		expect(await launchJbcentralLogin(adapterDeps({ launchDetached: () => null }))).toEqual({
			outcome: "failed",
			reason: "launch-failed",
		});
	});
});

describe("Central process runner (real spawn)", () => {
	let binDir: string;

	const installed = () => join(binDir, ".local", "bin", "air");
	const homeOnly = () => ({ env: { HOME: binDir, USERPROFILE: binDir, PATH: "" } });

	function realDeps(script: string): JbcentralAdapterDependencies {
		mkdirSync(dirname(installed()), { recursive: true });
		writeFileSync(
			installed(),
			`#!/bin/sh
${script}
`,
		);
		chmodSync(installed(), 0o755);
		return homeOnly();
	}

	beforeEach(() => {
		binDir = mkdtempSync(join(tmpdir(), "air-runner-"));
	});

	afterEach(() => {
		rmSync(binDir, { recursive: true, force: true });
	});

	posix("parses a real child's bounded stdout", async () => {
		const { status } = await inspectJbcentral(
			realDeps("printf 'air 3.4.0 (commit: 0000000, built: real spawn)\n'"),
		);
		expect(status).toEqual({ state: "supported", version: "3.4.0", configured: false });
	});

	posix("a real non-zero exit and a missing executable stay closed reasons", async () => {
		expect((await inspectJbcentral(realDeps("exit 3"))).status).toEqual({
			state: "probe-failed",
			reason: "nonzero-exit",
		});
		rmSync(installed());
		expect((await inspectJbcentral(homeOnly())).status).toEqual({ state: "absent" });
	});

	posix("stdout at the bound parses, and past it is refused rather than buffered", async () => {
		const atBound = await inspectJbcentral(
			realDeps(`printf 'air 3.2.0 (commit: 0000000) '; printf '%4067s' ''`),
		);
		expect(atBound.status).toEqual({ state: "supported", version: "3.2.0", configured: false });

		const flood = await inspectJbcentral(
			realDeps(`printf 'air 3.4.0 (commit: 0000000) '\nyes SYNTHETIC_FLOOD | head -20000`),
		);
		expect(flood.status).toEqual({ state: "probe-failed", reason: "output-too-large" });
		expect(JSON.stringify(flood)).not.toContain("SYNTHETIC_FLOOD");
	});

	posix(
		"a child that outlives the version timeout is killed, and the timeout beats its exit code",
		async () => {
			const started = Date.now();
			const { status } = await inspectJbcentral(realDeps("sleep 20; exit 0"));
			expect(status).toEqual({ state: "probe-failed", reason: "timed-out" });
			expect(Date.now() - started).toBeLessThan(12_000);
		},
		20_000,
	);
});

describe("Central artifact watcher", () => {
	posix("re-arms from the nearest existing parent without reading the artifact", async () => {
		const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
		const existing = new Set(["/users/test"]);
		const callbacks = new Map<string, (entry: string | null) => void>();
		const watched: string[] = [];
		const closed: string[] = [];
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: (path, callback) => {
					watched.push(path);
					callbacks.set(path, callback);
					return { close: () => closed.push(path) };
				},
			}),
		);
		expect(watched).toEqual(["/users/test"]);

		existing.add("/users/test/.pi");
		callbacks.get("/users/test")?.(".pi");
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(watched.at(-1)).toBe("/users/test/.pi");

		existing.add("/users/test/.pi/agent/extensions");
		callbacks.get("/users/test/.pi")?.("agent");
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(watched.at(-1)).toBe("/users/test/.pi/agent/extensions");
		expect(closed).toEqual(["/users/test", "/users/test/.pi"]);
		expect(invalidations).toBe(0);

		existing.add(extensionPath);
		callbacks.get("/users/test/.pi/agent/extensions")?.("jetbrains-central.ts");
		expect(invalidations).toBe(1);

		stop();
		callbacks.get("/users/test/.pi/agent/extensions")?.("jetbrains-central.ts");
		expect(invalidations).toBe(1);
	});

	posix(
		"re-checks the artifact once a new watch is live, so a write during re-arm is not left to the poll",
		async () => {
			const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
			const existing = new Set(["/users/test"]);
			const callbacks = new Map<string, (entry: string | null) => void>();
			const watched: string[] = [];
			let invalidations = 0;
			const stop = watchJbcentralArtifact(
				() => {
					invalidations += 1;
				},
				adapterDeps({
					exists: (path) => existing.has(path),
					watchDirectory: (path, callback) => {
						watched.push(path);
						callbacks.set(path, callback);
						return { close: () => {} };
					},
				}),
			);
			for (const path of [
				"/users/test/.pi",
				"/users/test/.pi/agent",
				"/users/test/.pi/agent/extensions",
			]) {
				existing.add(path);
			}
			callbacks.get("/users/test")?.(".pi");
			existing.add(extensionPath);
			await new Promise((resolve) => setTimeout(resolve, 5));

			expect(watched.at(-1)).toBe("/users/test/.pi/agent/extensions");
			expect(invalidations).toBe(1);
			stop();
		},
	);

	posix(
		"re-arms deeper when a directory appears while the new watch is being installed",
		async () => {
			const existing = new Set(["/users/test"]);
			const callbacks = new Map<string, (entry: string | null) => void>();
			const watched: string[] = [];
			const stop = watchJbcentralArtifact(
				() => {},
				adapterDeps({
					exists: (path) => existing.has(path),
					watchDirectory: (path, callback) => {
						watched.push(path);
						callbacks.set(path, callback);
						if (path === "/users/test/.pi") {
							existing.add("/users/test/.pi/agent");
							existing.add("/users/test/.pi/agent/extensions");
						}
						return { close: () => {} };
					},
				}),
			);
			existing.add("/users/test/.pi");
			callbacks.get("/users/test")?.(".pi");
			const deadline = Date.now() + 1_000;
			while (watched.length < 3 && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}

			expect(watched).toEqual([
				"/users/test",
				"/users/test/.pi",
				"/users/test/.pi/agent/extensions",
			]);
			stop();
		},
	);

	posix("ignores unrelated churn in a watched ancestor of the artifact directory", async () => {
		const existing = new Set(["/users/test", "/users/test/.pi", "/users/test/.pi/agent"]);
		const callbacks = new Map<string, (entry: string | null) => void>();
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: (path, callback) => {
					callbacks.set(path, callback);
					return { close: () => {} };
				},
			}),
		);
		expect(callbacks.has("/users/test/.pi/agent")).toBe(true);

		for (let index = 0; index < 50; index += 1) {
			callbacks.get("/users/test/.pi/agent")?.("auth.json.lock");
			callbacks.get("/users/test/.pi/agent")?.("models-store.json");
			callbacks.get("/users/test/.pi/agent")?.(null);
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(invalidations).toBe(0);
		stop();
	});

	posix("ignores siblings of the artifact inside the extension directory", async () => {
		const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
		const existing = new Set([
			"/users/test",
			"/users/test/.pi",
			"/users/test/.pi/agent",
			"/users/test/.pi/agent/extensions",
		]);
		const callbacks = new Map<string, (entry: string | null) => void>();
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: (path, callback) => {
					callbacks.set(path, callback);
					return { close: () => {} };
				},
			}),
		);
		const fire = (entry: string | null): void =>
			callbacks.get("/users/test/.pi/agent/extensions")?.(entry);

		fire("some-other-extension.ts");
		expect(invalidations).toBe(0);

		existing.add(extensionPath);
		fire("jetbrains-central.ts");
		expect(invalidations).toBe(1);

		fire("jetbrains-central.ts");
		expect(invalidations).toBe(2);

		existing.delete(extensionPath);
		fire(null);
		expect(invalidations).toBe(3);
		stop();
	});

	posix("drops a callback from a superseded watcher instead of reclassifying it", async () => {
		const existing = new Set(["/users/test", "/users/test/.pi", "/users/test/.pi/agent"]);
		const callbacks = new Map<string, (entry: string | null) => void>();
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: (path, callback) => {
					callbacks.set(path, callback);
					return { close: () => {} };
				},
			}),
		);
		const ancestor = callbacks.get("/users/test/.pi/agent");
		expect(ancestor).toBeDefined();

		existing.add("/users/test/.pi/agent/extensions");
		ancestor?.("extensions");
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(callbacks.has("/users/test/.pi/agent/extensions")).toBe(true);

		const before = invalidations;
		ancestor?.(null);
		ancestor?.("auth.json.lock");
		expect(invalidations).toBe(before);
		stop();
	});

	posix("treats an unnamed event on the artifact directory as a possible replacement", async () => {
		const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
		const existing = new Set([
			"/users/test",
			"/users/test/.pi",
			"/users/test/.pi/agent",
			"/users/test/.pi/agent/extensions",
			extensionPath,
		]);
		const callbacks = new Map<string, (entry: string | null) => void>();
		const closed: string[] = [];
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: (path, callback) => {
					callbacks.set(path, callback);
					return { close: () => closed.push(path) };
				},
			}),
		);

		callbacks.get("/users/test/.pi/agent/extensions")?.(null);
		expect(invalidations).toBe(1);
		expect(closed).toEqual(["/users/test/.pi/agent/extensions"]);

		await new Promise((resolve) => setTimeout(resolve, 5));
		callbacks.get("/users/test/.pi/agent/extensions")?.("jetbrains-central.ts");
		expect(invalidations).toBe(2);
		stop();
	});

	posix("repairs a dropped add/remove event by polling artifact existence only", async () => {
		const extensionPath = "/users/test/.pi/agent/extensions/jetbrains-central.ts";
		const existing = new Set([
			"/users/test",
			"/users/test/.pi",
			"/users/test/.pi/agent",
			"/users/test/.pi/agent/extensions",
		]);
		let invalidations = 0;
		const stop = watchJbcentralArtifact(
			() => {
				invalidations += 1;
			},
			adapterDeps({
				exists: (path) => existing.has(path),
				watchDirectory: () => ({ close: () => {} }),
			}),
		);

		const waitForInvalidations = async (expected: number): Promise<void> => {
			const deadline = Date.now() + 1_000;
			while (invalidations < expected && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
		};
		existing.add(extensionPath);
		await waitForInvalidations(1);
		existing.delete(extensionPath);
		await waitForInvalidations(2);
		expect(invalidations).toBe(2);
		stop();
	});
});

describe("Central paths and install guidance", () => {
	let tempHome: string | undefined;

	afterEach(() => {
		if (tempHome) rmSync(tempHome, { recursive: true, force: true });
		tempHome = undefined;
	});

	posix("finds the installer fallback and ignores the legacy binary names", async () => {
		tempHome = mkdtempSync(join(tmpdir(), "air-home-"));
		const binDir = join(tempHome, ".local", "bin");
		mkdirSync(binDir, { recursive: true });
		const air = join(binDir, "air");
		writeFileSync(air, "#!/bin/sh\n");
		chmodSync(air, 0o755);

		const deps = {
			env: { HOME: tempHome, USERPROFILE: tempHome, PATH: "" },
			which: () => null,
			run: answersVersion,
		};
		expect(await resolveJbcentralBin(deps)).toBe(air);
		rmSync(air);
		writeFileSync(join(binDir, "central"), "#!/bin/sh\n");
		writeFileSync(join(binDir, "jbcentral"), "#!/bin/sh\n");
		expect(await resolveJbcentralBin(deps)).toBeNull();
	});

	test("rejects a relative PATH result", async () => {
		expect(
			await resolveJbcentralBin(adapterDeps({ which: () => "air", exists: () => false })),
		).toBeNull();
	});

	posix("uses the global extension even with a custom PI agent directory", () => {
		const env = { HOME: "/home/person", USERPROFILE: "/home/person" };
		expect(
			jbcentralExtensionPath({ env: { ...env, PI_CODING_AGENT_DIR: "/tmp/custom-agent" } }),
		).toBe("/home/person/.pi/agent/extensions/jetbrains-central.ts");
	});

	test("reads the home PI itself reads: USERPROFILE on Windows, HOME elsewhere", () => {
		const env = { HOME: "/msys/person", USERPROFILE: "/profile/person" };
		expect(jbcentralExtensionPath({ env, platform: "win32" })).toBe(
			join("/profile/person", ".pi", "agent", "extensions", "jetbrains-central.ts"),
		);
		expect(jbcentralExtensionPath({ env, platform: "darwin" })).toBe(
			join("/msys/person", ".pi", "agent", "extensions", "jetbrains-central.ts"),
		);
	});

	test("the installer fallback is the exact path each OS's installer writes", async () => {
		const env = { HOME: "/msys/person", USERPROFILE: "/profile/person" };
		const onlyExisting = (existing: string) => (path: string) => path === existing;
		const windowsInstall = join("/profile/person", ".local", "bin", "air.exe");
		const posixInstall = join("/msys/person", ".local", "bin", "air");

		expect(
			await resolveJbcentralBin({
				env,
				platform: "win32",
				which: () => null,
				exists: onlyExisting(windowsInstall),
				run: answersVersion,
			}),
		).toBe(windowsInstall);
		expect(
			await resolveJbcentralBin({
				env,
				platform: "darwin",
				which: () => null,
				exists: onlyExisting(posixInstall),
				run: answersVersion,
			}),
		).toBe(posixInstall);
		expect(
			await resolveJbcentralBin({
				env,
				platform: "win32",
				which: () => null,
				exists: onlyExisting(join("/profile/person", ".local", "bin", "air")),
				run: answersVersion,
			}),
		).toBeNull();
	});

	test("returns official per-OS install plans", () => {
		const base = "https://download.jetbrains.com/air-cli/stable";
		expect(jbcentralInstall("darwin")).toEqual({
			platform: "darwin",
			shell: "bash",
			command: `curl -fsSL ${base}/install.sh | bash`,
		});
		expect(jbcentralInstall("win32")).toEqual({
			platform: "win32",
			shell: "powershell",
			command: `irm ${base}/install.ps1 | iex`,
		});
	});
});
