import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkArtifactFiles } from "../../packages/server/src/artifacts";
import { artifactTools } from "../../packages/server/src/extensions/artifactTools";
import {
	registryInlineExtensions,
	supersedingExtension,
} from "../../packages/server/src/extensions/inline";
import { interactiveTools } from "../../packages/server/src/extensions/interactive";
import { createExtensionQueries } from "../../packages/server/src/extensions/queries";
import { serverExtensions } from "../../packages/server/src/extensions/registry";
import { resolveExtensionSkillRoots } from "../../packages/server/src/extensions/skills";
import {
	setArtifactFileCheck,
	workspaceFiles,
} from "../../packages/server/src/extensions/workspaceFiles";

const noneDisabled = () => false;
const allDisabled = () => true;
const previewFile = "draft.html";
const question = "Which design?";
const answer = {
	cancelled: false,
	answers: [{ questionIndex: 0, question, kind: "option", answer: "Light", previewFile }],
};
const session = {
	workspaceFiles,
	expectToolResponse() {},
	async awaitToolResponse(id) {
		assert.equal(id, "call");
		return { kind: "response", value: answer };
	},
};

// Drive the same inline factory wrappers a session receives, recording only pi's registrations.
async function toolsFor(entries, kind = "extensions", isDisabled = noneDisabled, settingValue) {
	const tools = new Map();
	const pi = new Proxy(
		{
			registerTool(tool) {
				assert(!tools.has(tool.name), `duplicate tool ${tool.name}`);
				tools.set(tool.name, tool);
			},
		},
		{ get: (target, key) => Reflect.get(target, key) ?? (() => {}) },
	);
	for (const { factory } of registryInlineExtensions(
		kind,
		isDisabled,
		entries,
		session,
		settingValue,
	))
		await factory(pi);
	return tools;
}

export async function serverBehavior(root) {
	const entries = serverExtensions();
	const cwd = join(root, "workspace");
	mkdirSync(cwd, { recursive: true });
	setArtifactFileCheck(checkArtifactFiles);
	await workspaceFiles.ensureArtifactsDir(cwd);
	writeFileSync(join(cwd, previewFile), "<p>Test</p>");
	const published = `${workspaceFiles.artifactsDir}report.md`;
	writeFileSync(join(cwd, published), "# Report");
	const tools = await toolsFor(entries);
	const execute = (name, args) =>
		tools.get(name).execute("call", args, undefined, undefined, { cwd, hasUI: false });
	assert.equal((await toolsFor(entries, "extensions", allDisabled)).size, 0);
	assert.equal(artifactTools(allDisabled).size, 0);
	assert.equal(interactiveTools(allDisabled).size, 0);
	const artifacts = artifactTools(noneDisabled);
	const next = { suggestions: [" Run   tests ", "run tests", "Open PR"] };
	const suggestions = await execute("suggest_next_steps", next);
	const ask = {
		questions: [
			{
				question,
				header: "Design",
				options: [
					{ label: "Light", description: "Paper", previewFile },
					{ label: "Dark", description: "Night" },
				],
			},
		],
	};
	const asked = await execute("ask_user_question", ask);
	assert.deepEqual(asked.details.answers, answer.answers);
	const description = interactiveTools(noneDisabled)
		.get("ask_user_question")
		.describeResponse(ask, answer);
	assert.equal(description, asked.content.map(({ text }) => text).join(""));
	assert.match(description, /Light/);
	const questionArtifacts = artifacts.get("ask_user_question");
	assert.deepEqual(questionArtifacts.presented(ask, asked.details), [previewFile]);
	assert.deepEqual(questionArtifacts.picked(ask, asked.details), [previewFile]);
	const plain = await toolsFor(
		entries.filter(({ extension }) => extension.name === "ask-user-question"),
		"extensions",
		noneDisabled,
		() => false,
	);
	assert.match(tools.get("ask_user_question").description, /previewFile/);
	assert.doesNotMatch(plain.get("ask_user_question").description, /previewFile/);

	const outputs = { filepaths: ["report.md", published] };
	const files = await execute("present_files", outputs);
	assert.deepEqual(files.details.files, [published]);
	assert.deepEqual(artifacts.get("present_files").published(outputs, files.details), [published]);
	await assert.rejects(
		execute("present_files", { filepaths: [published, previewFile] }),
		/nothing was published/,
	);

	const diagram = { type: "diagram", mermaid: "flowchart LR\n A --> B" };
	const drawing = await execute("visualize", diagram);
	const [saved] = artifacts.get("visualize").presented(diagram, drawing.details);
	assert.match(saved, /^\.thinkrail\/context\/visualize\/.+\.md$/);
	const markdown = readFileSync(join(cwd, saved), "utf8");
	assert(markdown.includes(diagram.mermaid));
	await assert.rejects(
		execute("visualize", { type: "diagram", mermaid: "flowchart LR\n A -->" }),
		/invalid Mermaid syntax/,
	);
	await assert.rejects(
		execute("visualize", { type: "file", path: "missing.html" }),
		/no such file/,
	);

	const web = entries.find(({ extension }) => extension.name === "web-access");
	const children = await toolsFor(entries, "childExtensions");
	assert.deepEqual([...children.keys()].sort(), [
		"fetch_content",
		"get_search_content",
		"source_check",
		"web_search",
	]);
	const [skills] = resolveExtensionSkillRoots(web);
	const librarian = readFileSync(join(skills, "librarian/SKILL.md"), "utf8");
	assert.match(librarian, /name: librarian/);
	const stored = { responseId: "not-a-saved-search" };
	const missing = await execute("get_search_content", stored);
	assert.match(missing.content[0].text, /No stored results/);
	return {
		next,
		suggestions,
		ask,
		asked,
		outputs,
		files,
		diagram,
		markdown,
		stored,
		missing,
		librarian,
		guidance: Object.fromEntries([...tools].map(([name, tool]) => [name, tool.promptGuidelines])),
	};
}

export async function insightsBehavior(root, runtime) {
	const extension = "session-insights";
	const vanilla = "@thinkrail/pi-session-insights";
	const descriptor = supersedingExtension(vanilla, noneDisabled);
	assert.equal(descriptor.name, extension);
	assert.equal(supersedingExtension(vanilla, allDisabled), undefined);
	const sessions = join(root, "sessions");
	const dir = join(sessions, "project");
	mkdirSync(dir, { recursive: true });
	const timestamp = "2026-03-01T00:00:00.000Z";
	const sessionId = "parity";
	const transcript = [
		{ type: "session", version: 3, id: sessionId, cwd: "/project", timestamp },
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp,
			message: { role: "user", content: "Review the report", timestamp: Date.parse(timestamp) },
		},
	];
	writeFileSync(
		join(dir, `2026-03-01T00-00-00-000Z_${sessionId}.jsonl`),
		`${transcript.map((line) => JSON.stringify(line)).join("\n")}\n`,
	);
	const signals = [];
	let off = false;
	const dispatcher = createExtensionQueries({
		isDisabled: () => off,
		services(name, signal, history) {
			assert.equal(name, extension);
			assert.equal(history, true);
			signals.push(signal);
			return {
				signal,
				// Distribution changes must not change the on-disk location or schema.
				dataDir: join(dirname(root), "data", name),
				log: console,
				history: {
					sessionsRoot: () => sessions,
					childTranscriptDirs: async () => [],
					sessionStatus: () => ({ live: true, completion: null }),
					sessionScope: () => ({
						projects: [{ id: "p", name: "Project", kind: "repository" }],
						locate: (cwd) =>
							cwd === "/project"
								? { projectId: "p", workspaceId: "w", workspaceName: "main", workspace: "open" }
								: null,
					}),
				},
			};
		},
	});
	const query = (method, params = {}) => dispatcher.query({ extension, method, params });
	let list;
	for (let attempt = 0; attempt < 50; attempt++) {
		list = await query("sessions.list", { scope: { kind: "all" } });
		if (list.state.phase === "ready") break;
		await Bun.sleep(20);
	}
	assert.equal(list.state.phase, "ready");
	assert.equal(list.apiVersion, descriptor.apiVersion);
	assert.equal(list.rows.length, 1);
	const [row] = list.rows;
	assert.equal(row.sessionId, sessionId);
	assert.equal(row.workspaceName, "main");
	assert.equal(row.firstPrompt, "Review the report");
	assert.equal(row.live, true);
	const labels = () => query("labels.get", { sessionIds: [sessionId] });
	const initial = await labels();
	if (runtime)
		assert.equal(
			initial.sessions[0].note,
			"Keep",
			"read bundled labels after switching to installed",
		);
	else assert.deepEqual(initial.sessions, []);
	const written = await query("labels.set", { sessionId, labels: [" review "], note: "Keep" });
	assert.equal(written.ok, true);
	assert.equal(signals.length, 1);
	const pending = labels();
	off = true;
	dispatcher.releaseDisabled();
	await assert.rejects(pending, { code: "EXTENSION_DISABLED" });
	assert(signals[0].aborted);
	await assert.rejects(labels(), { code: "EXTENSION_DISABLED" });
	off = false;
	const persisted = await labels();
	assert.deepEqual(persisted.sessions[0].labels, ["review"]);
	assert.equal(persisted.sessions[0].note, "Keep");
	assert.equal(signals.length, 2);
	if (runtime) {
		const source = runtime.records().find(({ name }) => name === extension).source;
		await runtime.update(source);
		dispatcher.releaseDisabled();
		assert(signals[1].aborted);
		assert.deepEqual(await labels(), persisted);
		await runtime.remove(source);
		dispatcher.releaseDisabled();
		assert(signals[2].aborted);
		await assert.rejects(labels(), { code: "UNKNOWN_EXTENSION_QUERY" });
		assert.equal(supersedingExtension(vanilla, noneDisabled), undefined);
	}
	return { row, persisted };
}
