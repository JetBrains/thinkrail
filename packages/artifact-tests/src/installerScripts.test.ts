import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repositoryRoot = resolve(import.meta.dir, "../../..");
const shellInstaller = join(repositoryRoot, "install.sh");
const powershellInstaller = join(repositoryRoot, "install.ps1");
const roots: string[] = [];
const binaryBody = "controlled thinkrail artifact\n";
const binaryHash = createHash("sha256").update(binaryBody).digest("hex");
const powershell = Bun.which("powershell.exe") ?? Bun.which("pwsh");
const POWERSHELL_TEST_TIMEOUT_MS = 30_000;
const POWERSHELL_WARM_UP_TIMEOUT_MS = 120_000;

interface Fixture {
	root: string;
	home: string;
	prefix: string;
	fakeBin: string;
	curlLog: string;
}

interface ScriptResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

function shellPath(path: string): string {
	const slash = path.replace(/\\/g, "/");
	const drive = slash.match(/^([A-Za-z]):\/(.*)$/);
	return drive ? `/${drive[1]?.toLowerCase()}/${drive[2]}` : slash;
}

function makeFixture(): Fixture {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-installer-test-"));
	roots.push(root);
	const home = join(root, "home");
	const prefix = join(root, "prefix");
	const fakeBin = join(root, "fake-bin");
	mkdirSync(home, { recursive: true });
	mkdirSync(fakeBin, { recursive: true });
	writeTool(
		fakeBin,
		"uname",
		`if [ "\${1:-}" = "-m" ]; then printf '%s\\n' "\${FAKE_UNAME_M:-x86_64}"; else printf '%s\\n' "\${FAKE_UNAME_S:-Linux}"; fi\n`,
	);
	writeTool(
		fakeBin,
		"sysctl",
		`[ "$*" = "-n sysctl.proc_translated" ] || exit 1\nprintf '%s\\n' "\${FAKE_PROC_TRANSLATED:-0}"\n`,
	);
	writeTool(
		fakeBin,
		"mktemp",
		`last=""
for arg in "$@"; do last="$arg"; done
case "$last" in
    *X) ;;
    *X*) printf 'BSD mktemp requires trailing Xs: %s\\n' "$last" >&2; exit 91 ;;
esac
exec /usr/bin/mktemp "$@"
`,
	);
	writeTool(
		fakeBin,
		"curl",
		`out=""
url=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        -o) out="$2"; shift 2 ;;
        *) url="$1"; shift ;;
    esac
done
printf '%s\\n' "$url" >> "$FAKE_CURL_LOG"
case "$url" in
    https://api.github.com/*)
        printf '%s\\n' "$FAKE_API_BODY"
        ;;
    */SHA256SUMS)
        printf '%s  %s\\n' "$FAKE_BINARY_HASH" "$FAKE_ASSET_NAME" > "$out"
        [ -z "\${FAKE_GZIP_FILE:-}" ] || printf '%s  %s\\n' "$FAKE_GZIP_HASH" "$FAKE_ASSET_NAME.gz" >> "$out"
        ;;
    https://github.com/*/releases/download/*.gz)
        cat "$FAKE_GZIP_FILE" > "$out"
        ;;
    https://github.com/*/releases/download/*)
        printf '%s' "$FAKE_BINARY_BODY" > "$out"
        ;;
    *)
        printf 'unexpected URL: %s\\n' "$url" >&2
        exit 97
        ;;
esac
`,
	);
	writeTool(
		fakeBin,
		"cygpath",
		`mode="$1"
shift
[ "\${1:-}" = "--" ] && shift
value="$1"
case "$mode" in
    -u)
        if [ "$value" = "$USERPROFILE" ]; then
            printf '%s\\n' "$FAKE_USERPROFILE_POSIX"
        else
            printf '%s\\n' "$value"
        fi
        ;;
    -m) printf '%s\\n' "$FAKE_NATIVE_PREFIX" ;;
    *) exit 2 ;;
esac
`,
	);
	return { root, home, prefix, fakeBin, curlLog: join(root, "curl.log") };
}

function writeTool(directory: string, name: string, body: string): void {
	const path = join(directory, name);
	writeFileSync(path, `#!/usr/bin/env bash\n${body}`);
	chmodSync(path, 0o755);
}

function runInstaller(
	fixture: Fixture,
	args: readonly string[],
	overrides: Record<string, string | undefined> = {},
): ScriptResult {
	const fakeBin = shellPath(fixture.fakeBin);
	const home = shellPath(fixture.home);
	const assetName = overrides.FAKE_ASSET_NAME ?? "thinkrail-linux-x64";
	const child = Bun.spawnSync(
		[
			"bash",
			"-c",
			'export PATH="$1:$PATH"; shift; exec bash "$@"',
			"installer-test",
			fakeBin,
			shellPath(shellInstaller),
			...args,
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				HOME: home,
				SHELL: "/bin/bash",
				FAKE_UNAME_S: "Linux",
				FAKE_UNAME_M: "x86_64",
				FAKE_API_BODY: '{"tag_name":"v1.2.3"}',
				FAKE_ASSET_NAME: assetName,
				FAKE_BINARY_BODY: binaryBody,
				FAKE_BINARY_HASH: binaryHash,
				FAKE_CURL_LOG: shellPath(fixture.curlLog),
				...overrides,
			},
		},
	);
	return {
		exitCode: child.exitCode,
		stdout: child.stdout.toString(),
		stderr: child.stderr.toString(),
	};
}

function gzipDownload(fixture: Fixture, hash?: string): Record<string, string> {
	const file = join(fixture.root, "binary.gz");
	const body = Bun.gzipSync(binaryBody);
	writeFileSync(file, body);
	return {
		FAKE_GZIP_FILE: shellPath(file),
		FAKE_GZIP_HASH: hash ?? createHash("sha256").update(body).digest("hex"),
	};
}

function curlRequests(fixture: Fixture): string[] {
	if (!existsSync(fixture.curlLog)) return [];
	return readFileSync(fixture.curlLog, "utf8").trim().split("\n").filter(Boolean);
}

function runPowerShellInstaller(
	fixture: Fixture,
	channel: string,
	version: string,
	tag = "v1.2.3",
	prefix = "C:/isolated/thinkrail",
): ScriptResult {
	const wrapper = join(fixture.root, "invoke-installer.ps1");
	const networkLog = join(fixture.root, "powershell-network.log");
	writeFileSync(
		wrapper,
		`function global:Invoke-RestMethod {
    Add-Content -LiteralPath $env:FAKE_NETWORK_LOG -Value "api"
    return [pscustomobject]@{ tag_name = $env:FAKE_TAG }
}
function global:Invoke-WebRequest {
    param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile)
    Add-Content -LiteralPath $env:FAKE_NETWORK_LOG -Value ("artifact:" + $Uri)
    if ($Uri -notlike "*/SHA256SUMS") { throw "controlled artifact stop" }
    Set-Content -LiteralPath $OutFile -Value (("0" * 64) + "  thinkrail-windows-x64.exe")
}
& $env:THINKRAIL_INSTALLER -Channel $env:TEST_CHANNEL -Version $env:TEST_VERSION -Prefix $env:TEST_PREFIX -NoModifyPath
`,
	);
	return spawnPowerShellWrapper(wrapper, {
		TEST_CHANNEL: channel,
		TEST_VERSION: version,
		TEST_PREFIX: prefix,
		FAKE_TAG: tag,
		FAKE_NETWORK_LOG: networkLog,
	});
}

function runPowerShellInstall(
	fixture: Fixture,
	version: string,
	extraEnv: Record<string, string> = {},
): ScriptResult {
	const wrapper = join(fixture.root, "run-installer.ps1");
	writeFileSync(
		wrapper,
		`function global:Invoke-RestMethod {
    return [pscustomobject]@{ tag_name = $env:FAKE_TAG }
}
function global:Invoke-WebRequest {
    param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile)
    if ($Uri -like "*/SHA256SUMS") {
        $sums = @("$env:FAKE_HASH  thinkrail-windows-x64.exe")
        if ($env:FAKE_GZIP_FILE) { $sums += "$env:FAKE_GZIP_HASH  thinkrail-windows-x64.exe.gz" }
        Set-Content -LiteralPath $OutFile -Value $sums
    } elseif ($Uri -like "*.gz") {
        Copy-Item -LiteralPath $env:FAKE_GZIP_FILE -Destination $OutFile
    } else {
        Set-Content -LiteralPath $OutFile -Value $env:FAKE_BODY -NoNewline
    }
}
function global:Get-FileHash {
    param([string]$Algorithm, [string]$Path)
    $hash = if ($Path -like "*.gz") { $env:FAKE_GZIP_HASH } else { $env:FAKE_HASH }
    return [pscustomobject]@{ Hash = $hash }
}
& $env:THINKRAIL_INSTALLER -Channel "stable" -Version $env:TEST_VERSION -Prefix $env:TEST_PREFIX -NoModifyPath
`,
	);
	return spawnPowerShellWrapper(wrapper, {
		USERPROFILE: fixture.home,
		TEST_VERSION: version,
		TEST_PREFIX: fixture.prefix,
		FAKE_TAG: `v${version}`,
		FAKE_HASH: binaryHash,
		FAKE_BODY: binaryBody,
		...extraEnv,
	});
}

function spawnPowerShellWrapper(wrapper: string, env: Record<string, string>): ScriptResult {
	if (!powershell) throw new Error("PowerShell is unavailable");
	const child = Bun.spawnSync(
		[powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", wrapper],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				OS: "Windows_NT",
				THINKRAIL_INSTALLER: powershellInstaller,
				...env,
			},
		},
	);
	return {
		exitCode: child.exitCode,
		stdout: child.stdout.toString(),
		stderr: child.stderr.toString(),
	};
}

afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("install.sh validation", () => {
	test.each([
		[["--channel"], "requires a value"],
		[["--prefix="], "requires a value"],
		[["--version", "v1.2.3"], "Invalid version"],
		[
			["--channel", "stable", "--version", "1.2.3-nightly.4"],
			"does not belong to the stable channel",
		],
		[["--channel", "nightly", "--version", "1.2.3"], "does not belong to the nightly channel"],
	])("rejects %j before network access", (args, message) => {
		const fixture = makeFixture();
		const result = runInstaller(fixture, args);
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain(message);
		expect(curlRequests(fixture)).toEqual([]);
	});

	test("reports a release response without a usable tag before artifact download", () => {
		const fixture = makeFixture();
		const result = runInstaller(fixture, ["--channel", "nightly"], {
			FAKE_API_BODY: '{"tag_name":"v1.2.3"}',
		});
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("Failed to resolve a nightly release");
		expect(curlRequests(fixture)).toHaveLength(1);
		expect(curlRequests(fixture)[0]).toContain("api.github.com");
	});

	test("rejects a resolved tag from the wrong channel before artifact download", () => {
		const fixture = makeFixture();
		const result = runInstaller(fixture, ["--channel", "stable"], {
			FAKE_API_BODY: '{"tag_name":"v1.2.3-nightly.4"}',
		});
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("Invalid resolved tag for the stable channel");
		expect(curlRequests(fixture)).toHaveLength(1);
		expect(curlRequests(fixture)[0]).toContain("api.github.com");
	});

	test("requires an absolute prefix and expands current-user tilde", () => {
		const relative = makeFixture();
		const refused = runInstaller(relative, ["--version", "1.2.3", "--prefix", "tools"]);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stderr).toContain("must be an absolute path");
		expect(curlRequests(relative)).toEqual([]);

		const expanded = makeFixture();
		const installed = runInstaller(expanded, [
			"--version",
			"1.2.3",
			"--prefix",
			"~/tools",
			"--no-modify-path",
		]);
		expect(installed.exitCode).toBe(0);
		expect(readFileSync(join(expanded.home, "tools", "bin", "thinkrail"), "utf8")).toBe(binaryBody);
	});
});

describe.skipIf(process.platform !== "win32" || !powershell)("install.ps1 validation", () => {
	beforeAll(() => {
		if (!powershell) throw new Error("PowerShell is unavailable");
		const warmUp = Bun.spawnSync(
			[powershell, "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(warmUp.exitCode).toBe(0);
	}, POWERSHELL_WARM_UP_TIMEOUT_MS);

	test(
		"recognizes its bin dir on PATH whichever separator an entry is spelled with",
		() => {
			if (!powershell) throw new Error("PowerShell is unavailable");
			const fixture = makeFixture();
			const definition = /^function Test-ThinkRailOnPath \{[\s\S]*?^\}/m.exec(
				readFileSync(powershellInstaller, "utf8"),
			)?.[0];
			if (!definition) throw new Error("install.ps1 defines no Test-ThinkRailOnPath");
			const script = join(fixture.root, "on-path.ps1");
			writeFileSync(
				script,
				[
					definition,
					"$dir = 'C:\\Users\\me\\.thinkrail\\bin'",
					"Write-Output (Test-ThinkRailOnPath -Dir $dir -PathEntries @('C:/Users/me/.thinkrail/bin'))",
					"Write-Output (Test-ThinkRailOnPath -Dir $dir -PathEntries @('c:/users/ME/.thinkrail/bin/'))",
					"Write-Output (Test-ThinkRailOnPath -Dir $dir -PathEntries @('C:\\Users\\me\\.thinkrail\\bin\\'))",
					"Write-Output (Test-ThinkRailOnPath -Dir 'C:/Users/me/.thinkrail/bin' -PathEntries @('C:\\Users\\me\\.thinkrail\\bin'))",
					"Write-Output (Test-ThinkRailOnPath -Dir $dir -PathEntries @('C:/Other/bin'))",
				].join("\n"),
			);
			const child = Bun.spawnSync(
				[
					powershell,
					"-NoProfile",
					"-NonInteractive",
					"-ExecutionPolicy",
					"Bypass",
					"-File",
					script,
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			expect(child.stderr.toString()).toBe("");
			expect(child.stdout.toString().trim().split(/\r?\n/)).toEqual([
				"True",
				"True",
				"True",
				"True",
				"False",
			]);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test.each([
		["stable", "v1.2.3", "Invalid version"],
		["stable", "1.2.3-nightly.4", "does not belong to the stable channel"],
		["nightly", "1.2.3", "does not belong to the nightly channel"],
	])(
		"rejects %s/%s before network access",
		(channel, requested, message) => {
			const fixture = makeFixture();
			const result = runPowerShellInstaller(fixture, channel, requested);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}\n${result.stderr}`).toContain(message);
			expect(existsSync(join(fixture.root, "powershell-network.log"))).toBe(false);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test.each(["C:/isolated/100%", "C:/isolated/unsafe!prefix"])(
		"rejects the cmd-unsafe prefix %s before network access",
		(prefix) => {
			const fixture = makeFixture();
			const result = runPowerShellInstaller(fixture, "stable", "1.2.3", "v1.2.3", prefix);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}\n${result.stderr}`).toContain("Invalid prefix");
			expect(existsSync(join(fixture.root, "powershell-network.log"))).toBe(false);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test(
		"rejects a resolved stable tag before constructing an artifact URL",
		() => {
			const fixture = makeFixture();
			const result = runPowerShellInstaller(fixture, "stable", "latest", "v1.2.3-nightly.4");
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}\n${result.stderr}`).toContain(
				"Invalid resolved tag for the stable channel",
			);
			expect(readFileSync(join(fixture.root, "powershell-network.log"), "utf8").trim()).toBe("api");
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test.each([
		["stable", "1.2.3", "v1.2.3"],
		["nightly", "1.2.3-nightly.7", "v1.2.3-nightly.7"],
	])(
		"constructs the exact %s artifact target",
		(channel, requested, tag) => {
			const fixture = makeFixture();
			const result = runPowerShellInstaller(fixture, channel, requested);
			expect(result.exitCode).not.toBe(0);
			const requests = readFileSync(join(fixture.root, "powershell-network.log"), "utf8")
				.trim()
				.split(/\r?\n/);
			expect(requests).toHaveLength(2);
			expect(requests[0]).toEndWith(`/releases/download/${tag}/SHA256SUMS`);
			expect(requests[1]).toEndWith(`/releases/download/${tag}/thinkrail-windows-x64.exe`);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test(
		"downloads and unpacks the compressed CLI when the release lists one",
		() => {
			const fixture = makeFixture();
			const file = join(fixture.root, "binary.gz");
			writeFileSync(file, Bun.gzipSync("unpacked executable"));
			const result = runPowerShellInstall(fixture, "1.0.0", {
				FAKE_GZIP_FILE: file,
				FAKE_GZIP_HASH: createHash("sha256").update(readFileSync(file)).digest("hex"),
			});
			expect(result.exitCode).toBe(0);
			expect(readFileSync(join(fixture.prefix, "bin", "thinkrail.exe"), "utf8")).toBe(
				"unpacked executable",
			);
		},
		POWERSHELL_TEST_TIMEOUT_MS,
	);

	test(
		"rewrites install.json when run over an existing install",
		() => {
			const fixture = makeFixture();
			const metaFile = join(fixture.home, ".config", "thinkrail", "install.json");

			const first = runPowerShellInstall(fixture, "1.0.0");
			expect(first.exitCode).toBe(0);
			expect(JSON.parse(readFileSync(metaFile, "utf8"))).toMatchObject({ version: "1.0.0" });

			const second = runPowerShellInstall(fixture, "2.0.0");
			expect(second.stderr).not.toContain("Replace");
			expect(second.exitCode).toBe(0);
			expect(JSON.parse(readFileSync(metaFile, "utf8"))).toMatchObject({
				version: "2.0.0",
				tag: "v2.0.0",
			});
			expect(readdirSync(join(fixture.home, ".config", "thinkrail"))).toEqual(["install.json"]);
		},
		2 * POWERSHELL_TEST_TIMEOUT_MS,
	);
});

describe("install.sh controlled installation", () => {
	test.each([
		["stable", "1.2.3", "v1.2.3", "Linux", "x86_64", "thinkrail-linux-x64"],
		["nightly", "1.2.3-nightly.7", "v1.2.3-nightly.7", "Linux", "x86_64", "thinkrail-linux-x64"],
		["stable", "1.2.3", "v1.2.3", "Linux", "aarch64", "thinkrail-linux-arm64"],
		["nightly", "1.2.3-nightly.7", "v1.2.3-nightly.7", "Linux", "aarch64", "thinkrail-linux-arm64"],
		["stable", "1.2.3", "v1.2.3", "Darwin", "arm64", "thinkrail-darwin-arm64"],
		["nightly", "1.2.3-nightly.7", "v1.2.3-nightly.7", "Darwin", "arm64", "thinkrail-darwin-arm64"],
		["stable", "1.2.3", "v1.2.3", "Darwin", "x86_64", "thinkrail-darwin-x64"],
		["nightly", "1.2.3-nightly.7", "v1.2.3-nightly.7", "Darwin", "x86_64", "thinkrail-darwin-x64"],
	])(
		"selects the exact %s %s target (%s, %s/%s, %s)",
		(channel, version, tag, unameS, unameM, assetName) => {
			const fixture = makeFixture();
			const result = runInstaller(
				fixture,
				[
					"--channel",
					channel,
					"--version",
					version,
					"--prefix",
					shellPath(fixture.prefix),
					"--no-modify-path",
				],
				{ FAKE_UNAME_S: unameS, FAKE_UNAME_M: unameM, FAKE_ASSET_NAME: assetName },
			);
			expect(result.exitCode).toBe(0);
			const requests = curlRequests(fixture);
			expect(requests).toHaveLength(2);
			expect(requests[0]).toContain(`/releases/download/${tag}/SHA256SUMS`);
			expect(requests[1]).toEndWith(`/releases/download/${tag}/${assetName}`);
			const metadata = JSON.parse(
				readFileSync(join(fixture.home, ".config", "thinkrail", "install.json"), "utf8"),
			);
			expect(metadata).toMatchObject({ channel, version, tag, path_entry_added: false });
			expect(
				readdirSync(join(fixture.home, ".config", "thinkrail")).filter((name) =>
					name.includes(".tmp."),
				),
			).toEqual([]);
		},
	);

	test("downloads and unpacks the compressed CLI when the release lists one", () => {
		const fixture = makeFixture();
		const args = ["--version", "1.2.3", "--prefix", shellPath(fixture.prefix), "--no-modify-path"];
		const result = runInstaller(fixture, args, gzipDownload(fixture));
		expect(result.exitCode).toBe(0);
		expect(curlRequests(fixture).map((url) => url.split("/").at(-1))).toEqual([
			"SHA256SUMS",
			"thinkrail-linux-x64.gz",
		]);
		expect(readFileSync(join(fixture.prefix, "bin", "thinkrail"), "utf8")).toBe(binaryBody);
	});

	test("a compressed CLI with the wrong checksum leaves the installed one unchanged", () => {
		const fixture = makeFixture();
		const installed = join(fixture.prefix, "bin", "thinkrail");
		mkdirSync(join(fixture.prefix, "bin"), { recursive: true });
		writeFileSync(installed, "old binary\n");
		const args = ["--version", "1.2.3", "--prefix", shellPath(fixture.prefix), "--no-modify-path"];
		const result = runInstaller(fixture, args, gzipDownload(fixture, "0".repeat(64)));
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("Checksum mismatch");
		expect(readFileSync(installed, "utf8")).toBe("old binary\n");
	});

	test("installs the native arm64 CLI from a Rosetta shell on Apple Silicon", () => {
		const fixture = makeFixture();
		const result = runInstaller(
			fixture,
			["--version", "1.2.3", "--prefix", shellPath(fixture.prefix), "--no-modify-path"],
			{
				FAKE_UNAME_S: "Darwin",
				FAKE_UNAME_M: "x86_64",
				FAKE_PROC_TRANSLATED: "1",
				FAKE_ASSET_NAME: "thinkrail-darwin-arm64",
			},
		);
		expect(result.exitCode).toBe(0);
		expect(curlRequests(fixture)[1]).toEndWith("/releases/download/v1.2.3/thinkrail-darwin-arm64");
	});

	test("installs under a Unix prefix containing Unicode and safe punctuation", () => {
		const fixture = makeFixture();
		const prefix = join(fixture.root, "José+dev@example");
		const result = runInstaller(fixture, [
			"--version",
			"1.2.3",
			"--prefix",
			shellPath(prefix),
			"--no-modify-path",
		]);
		expect(result.exitCode).toBe(0);
		expect(readFileSync(join(prefix, "bin", "thinkrail"), "utf8")).toBe(binaryBody);
	});

	test("records Git Bash installs with a native Unicode prefix", () => {
		const fixture = makeFixture();
		const profile = join(fixture.root, "native-profile");
		const prefix = join(fixture.root, "José+dev@example");
		mkdirSync(profile, { recursive: true });
		const result = runInstaller(
			fixture,
			["--version", "1.2.3", "--prefix", shellPath(prefix), "--no-modify-path"],
			{
				FAKE_UNAME_S: "MINGW64_NT-10.0",
				FAKE_ASSET_NAME: "thinkrail-windows-x64.exe",
				USERPROFILE: "C:/isolated/profile",
				FAKE_USERPROFILE_POSIX: shellPath(profile),
				FAKE_NATIVE_PREFIX: "C:/Users/José+dev@example/thinkrail",
			},
		);
		expect(result.exitCode).toBe(0);
		expect(existsSync(join(prefix, "bin", "thinkrail.exe"))).toBe(true);
		const metadata = JSON.parse(
			readFileSync(join(profile, ".config", "thinkrail", "install.json"), "utf8"),
		);
		expect(metadata).toMatchObject({
			prefix: "C:/Users/José+dev@example/thinkrail",
			path_entry_added: false,
		});
		expect(existsSync(join(fixture.home, ".config", "thinkrail", "install.json"))).toBe(false);
	});

	test.each([
		"# >>> thinkrail PATH >>>\nexport PATH=broken\n",
		"# <<< thinkrail PATH <<<\nexport KEEP=1\n",
		"# >>> thinkrail PATH >>>\n# >>> thinkrail PATH >>>\n# <<< thinkrail PATH <<<\n# <<< thinkrail PATH <<<\n",
	])("preserves malformed shell profile markers byte-for-byte", (profileBody) => {
		const fixture = makeFixture();
		const rcFile = join(fixture.home, ".bashrc");
		writeFileSync(rcFile, profileBody);
		const result = runInstaller(fixture, [
			"--version",
			"1.2.3",
			"--prefix",
			shellPath(fixture.prefix),
		]);
		expect(result.exitCode).toBe(0);
		expect(readFileSync(rcFile, "utf8")).toBe(profileBody);
		expect(result.stderr).toContain("malformed ThinkRail PATH markers");
		expect(result.stdout).toContain("Add to PATH:");
	});

	test("final rename failure preserves the old binary and removes the destination temp", () => {
		const fixture = makeFixture();
		const binDir = join(fixture.prefix, "bin");
		const destination = join(binDir, "thinkrail");
		mkdirSync(binDir, { recursive: true });
		writeFileSync(destination, "old binary\n");
		writeTool(
			fixture.fakeBin,
			"mv",
			`printf 'injected rename failure\\n' >&2
exit 88
`,
		);
		const result = runInstaller(fixture, [
			"--version",
			"1.2.3",
			"--prefix",
			shellPath(fixture.prefix),
			"--no-modify-path",
		]);
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr).toContain("previous executable was left unchanged");
		expect(readFileSync(destination, "utf8")).toBe("old binary\n");
		expect(readdirSync(binDir).filter((name) => name.startsWith(".thinkrail.new."))).toEqual([]);
		expect(existsSync(join(fixture.home, ".config", "thinkrail", "install.json"))).toBe(false);
	});
});
