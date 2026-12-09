import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configurePiRuntime, configurePiRuntimeFactory } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { mintViewToken, peopleState, principalFor } from "../people";
import { resetConfigCache } from "../settings";
import {
	BLOB_SIZE_LIMIT,
	serveBlob,
	serveWorktreeFile,
	serveWorktreeView,
	viewPolicy,
} from "./fileRoutes";
import { createServer, type RunningServer } from "./server";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x7f]);

let dataDir: string;
let repo: string;
let head: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;

function git(...args: string[]): string {
	const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(`git ${args.join(" ")} failed`);
	return new TextDecoder().decode(result.stdout).trim();
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-routes-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	repo = join(dataDir, "repo");
	mkdirSync(join(repo, "docs"), { recursive: true });
	git("init", "-b", "main");
	git("config", "user.email", "t@thinkrail.test");
	git("config", "user.name", "test");
	git("config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "docs", "shot.png"), PNG);
	writeFileSync(join(repo, "notes.md"), "# notes\n");
	writeFileSync(join(repo, "page.html"), "<script>globalThis.pwned = true</script>\n");
	writeFileSync(
		join(repo, "page.xhtml"),
		"<html><script>globalThis.pwned = true</script></html>\n",
	);
	writeFileSync(join(repo, "vector.svg"), "<svg><script>globalThis.pwned = true</script></svg>\n");
	git("add", "-A");
	git("commit", "-m", "init");
	head = git("rev-parse", "HEAD");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			{
				id: "w1",
				projectId: "p1",
				name: "w1",
				branch: "main",
				worktreePath: repo,
				baseBranch: "main",
				createdAt: 1,
			},
		]),
	);
});

afterEach(() => {
	rmSync(dataDir, { recursive: true, force: true });
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
});

test("/blob serves a commit's bytes with the shared type, cacheable forever", async () => {
	const response = await serveBlob(`/blob/w1/${head}/docs%2Fshot.png`);
	expect(response.status).toBe(200);
	expect(response.headers.get("Content-Type")).toBe("image/png");
	expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
	expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	expect(response.headers.get("Content-Security-Policy")).toBeNull();
	expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
});

test("/files and /blob use the same extension fallback as ResourceMeta", async () => {
	const worktree = await serveWorktreeFile("/files/w1/notes.md");
	const blob = await serveBlob(`/blob/w1/${head}/notes.md`);
	for (const response of [worktree, blob]) {
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("text/markdown");
		expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	}
});

test("active resource types are sandboxed on both raw routes", async () => {
	for (const [path, mime] of [
		["page.html", "text/html"],
		["page.xhtml", "application/xhtml+xml"],
		["vector.svg", "image/svg+xml"],
	] as const) {
		const worktree = await serveWorktreeFile(`/files/w1/${path}`);
		const blob = await serveBlob(`/blob/w1/${head}/${path}`);
		for (const response of [worktree, blob]) {
			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe(mime);
			expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
			expect(response.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
		}
	}
});

const VIEW = (path: string) => new URL(`http://127.0.0.1:4321/view/${path}`);

test("/view serves a workspace page for a browser: scripts sandboxed, sources scoped, no network", async () => {
	writeFileSync(join(repo, "docs", "style.css"), "p { color: red }");
	writeFileSync(join(repo, "docs", "app.mjs"), "export {};");
	const page = await serveWorktreeView("GET", VIEW("w1/page.html"));
	expect(page.status).toBe(200);
	expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
	expect(page.headers.get("Cache-Control")).toBe("no-store");
	expect(page.headers.get("X-Content-Type-Options")).toBe("nosniff");
	expect(page.headers.get("Access-Control-Allow-Origin")).toBeNull();
	expect(page.headers.get("Content-Security-Policy")).toBe(
		viewPolicy("http://127.0.0.1:4321/view/w1/"),
	);
	expect(viewPolicy("http://h/view/w1/")).toBe(
		"sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src http://h/view/w1/ 'unsafe-inline'; style-src http://h/view/w1/ 'unsafe-inline'; img-src http://h/view/w1/ data: blob:; font-src http://h/view/w1/ data:; media-src http://h/view/w1/ data: blob:; frame-src http://h/view/w1/; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri http://h/view/w1/; form-action 'none'",
	);
	expect(await page.text()).toContain("globalThis.pwned");

	for (const [path, type] of [
		["docs/style.css", "text/css; charset=utf-8"],
		["docs/app.mjs", "text/javascript; charset=utf-8"],
		["docs/shot.png", "image/png"],
	] as const) {
		const response = await serveWorktreeView("GET", VIEW(`w1/${path}`));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe(type);
		expect(response.headers.get("Content-Security-Policy")).toBeNull();
	}
	expect(
		(await serveWorktreeView("GET", VIEW("w1/vector.svg"))).headers.get("Content-Security-Policy"),
	).toBe(viewPolicy("http://127.0.0.1:4321/view/w1/"));
});

test("/view answers only GET and HEAD, and 404s outside the worktree", async () => {
	const post = await serveWorktreeView("POST", VIEW("w1/page.html"));
	expect(post.status).toBe(405);
	expect(post.headers.get("Allow")).toBe("GET, HEAD");
	expect((await serveWorktreeView("HEAD", VIEW("w1/page.html"))).status).toBe(200);
	for (const path of [
		"w1/..%2F..%2Fescaped.txt",
		"nope/page.html",
		"w1/docs",
		"w1/gone.html",
		"w1",
	]) {
		expect((await serveWorktreeView("GET", VIEW(path))).status).toBe(404);
	}
});

test("/blob 404s on malformed locations, absent blobs, and tree paths", async () => {
	expect((await serveBlob("/blob/w1/not-an-oid/notes.md")).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head.slice(0, 12)}/notes.md`)).status).toBe(404);
	expect((await serveBlob(`/blob/nope/${head}/notes.md`)).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head}/..%2F..%2Fescaped.txt`)).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head}/gone.txt`)).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head}/docs`)).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head}/`)).status).toBe(404);
	expect((await serveBlob("/blob/w1/")).status).toBe(404);
});

test("/blob refuses a chat without a project before any git, while /files still serves its folder", async () => {
	writeFileSync(
		join(dataDir, "chats.json"),
		JSON.stringify({
			version: 1,
			container: {
				id: "c",
				name: "Chats",
				path: join(dataDir, "chats"),
				slug: "chats",
				lastOpened: 1,
				kind: "chats",
			},
			chats: [
				{
					id: "chat1",
					projectId: "c",
					kind: "chat",
					name: "Chat",
					branch: "",
					worktreePath: repo,
					baseBranch: "",
				},
			],
		}),
	);
	expect((await serveBlob(`/blob/w1/${head}/notes.md`)).status).toBe(200);
	expect((await serveBlob(`/blob/chat1/${head}/notes.md`)).status).toBe(404);
	expect((await serveWorktreeFile("/files/chat1/notes.md")).status).toBe(200);
});

test("/files streams the worktree's current bytes with sniffed headers and never caches them", async () => {
	writeFileSync(join(repo, "notes.md"), "# edited\n");
	const response = await serveWorktreeFile("/files/w1/notes.md");
	expect(response.status).toBe(200);
	expect(response.headers.get("Cache-Control")).toBe("no-store");
	expect(response.headers.get("Content-Type")).toBe("text/markdown");
	expect(response.headers.get("Content-Length")).toBe("9");
	expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
	expect(await response.text()).toBe("# edited\n");

	const missing = await serveWorktreeFile("/files/w1/gone.md");
	expect(missing.status).toBe(404);
	expect(missing.headers.get("Cache-Control")).toBe("no-store");
	expect((await serveWorktreeFile("/files/w1/..%2Fescaped.txt")).status).toBe(404);
	expect((await serveWorktreeFile("/files/w1/docs")).status).toBe(404);
	expect((await serveWorktreeFile("/files/w1")).status).toBe(404);
});

test("/files with maxBytes serves a file within the cap, refuses a larger one, and rejects a bad cap", async () => {
	writeFileSync(join(repo, "notes.md"), "# edited\n");
	const within = await serveWorktreeFile("/files/w1/notes.md", "9");
	expect(within.status).toBe(200);
	expect(within.headers.get("Content-Length")).toBe("9");
	expect(await within.text()).toBe("# edited\n");
	const over = await serveWorktreeFile("/files/w1/notes.md", "8");
	expect(over.status).toBe(413);
	expect(over.headers.get("Cache-Control")).toBe("no-store");
	for (const bad of ["-1", "1.5", "lots", ""]) {
		expect((await serveWorktreeFile("/files/w1/notes.md", bad)).status).toBe(400);
	}
	expect((await serveWorktreeFile("/files/w1/gone.md", "9")).status).toBe(404);
});

test("the host passes /files its maxBytes from the request URL", async () => {
	const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
	const savedOffline = process.env.PI_OFFLINE;
	process.env.PI_CODING_AGENT_DIR = join(dataDir, "pi");
	process.env.PI_OFFLINE = "1";
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	configurePiRuntimeFactory();
	let server: RunningServer | undefined;
	try {
		server = await createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
		const base = `http://127.0.0.1:${server.port}/files/w1/notes.md`;
		const headers = { Authorization: `Bearer ${server.ownerToken}` };
		expect((await fetch(`${base}?maxBytes=8`)).status).toBe(403);
		expect((await fetch(`${base}?maxBytes=8`, { headers })).status).toBe(200);
		expect((await fetch(`${base}?maxBytes=7`, { headers })).status).toBe(413);
		expect((await fetch(`${base}?maxBytes=x`, { headers })).status).toBe(400);
		const view = await fetch(`http://127.0.0.1:${server.port}/view/w1/page.html`, { headers });
		expect(view.status).toBe(200);
		expect(view.headers.get("Content-Security-Policy")).toBe(
			viewPolicy(`http://127.0.0.1:${server.port}/view/w1/`),
		);
		const owner = principalFor(peopleState(), { ownerTokens: [server.ownerToken] });
		const { token } = mintViewToken(peopleState(), owner, "w1", "page.html");
		const tokenView = await fetch(`http://127.0.0.1:${server.port}/view/~${token}/w1/page.html`);
		expect(tokenView.status).toBe(200);
		expect(tokenView.headers.get("Content-Security-Policy")).toBe(
			viewPolicy(`http://127.0.0.1:${server.port}/view/~${token}/w1/`),
		);
		const docs = mintViewToken(peopleState(), owner, "w1", "docs/index.html").token;
		const viewBase = `http://127.0.0.1:${server.port}/view/~`;
		const viewed = (path: string) =>
			fetch(`${viewBase}${path}`).then((response) => response.status);
		expect(await viewed(`${docs}/w1/docs/shot.png`)).toBe(200);
		expect(await viewed(`${docs}/w1/page.html`)).toBe(403);
		expect(await viewed(`${docs}/w1/docs%2F..%2Fpage.html`)).toBe(403);
		expect(await viewed(`${docs}/w2/docs/shot.png`)).toBe(403);
		expect(await viewed("nope/w1/page.html")).toBe(403);
	} finally {
		await server?.shutdown();
		resetAnalyticsForTests();
		resetConfigCache();
		await resetJbcentralStateForTests();
		configurePiRuntimeFactory();
		configurePiRuntime(null);
		if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
		if (savedOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = savedOffline;
	}
});

test("/blob refuses objects above the response cap before reading their content", async () => {
	const large = join(repo, "large.bin");
	writeFileSync(large, "");
	truncateSync(large, BLOB_SIZE_LIMIT + 1);
	git("add", "large.bin");
	git("commit", "-m", "large blob");
	const oid = git("rev-parse", "HEAD");

	const response = await serveBlob(`/blob/w1/${oid}/large.bin`);
	expect(response.status).toBe(413);
	expect(await response.text()).toBe("blob too large");
});

test("file routes refuse .git and symlinks escaping the worktree", async () => {
	symlinkSync(dataDir, join(repo, "outside"));
	symlinkSync(join(repo, ".git"), join(repo, "metadata"));

	expect((await serveWorktreeFile("/files/w1/.git%2Fconfig")).status).toBe(404);
	expect((await serveWorktreeFile("/files/w1/metadata%2Fconfig")).status).toBe(404);
	expect((await serveWorktreeFile("/files/w1/outside%2Fworkspaces.json")).status).toBe(404);
	expect((await serveBlob(`/blob/w1/${head}/.git%2Fconfig`)).status).toBe(404);
	for (const path of [".git%2Fconfig", "metadata%2Fconfig", "outside%2Fworkspaces.json"]) {
		expect((await serveWorktreeView("GET", VIEW(`w1/${path}`))).status).toBe(404);
	}
});

test("/blob streams a multi-megabyte blob through a live server", async () => {
	const big = new Uint8Array(3 * 1024 * 1024);
	for (let index = 0; index < big.byteLength; index++) big[index] = (index * 31 + 7) & 0xff;
	writeFileSync(join(repo, "docs", "big.bin"), big);
	git("add", "-A");
	git("commit", "-m", "big");
	const commit = git("rev-parse", "HEAD");
	const server = Bun.serve({
		port: 0,
		fetch: (request) => serveBlob(new URL(request.url).pathname),
	});
	try {
		const response = await fetch(
			`http://127.0.0.1:${server.port}/blob/w1/${commit}/docs%2Fbig.bin`,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
		expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(big);
	} finally {
		server.stop(true);
	}
});
