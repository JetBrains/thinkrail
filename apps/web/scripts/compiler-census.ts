#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import {
	type ArrowFunctionExpression,
	type Function as FunctionNode,
	type Node,
	type Program,
	parseSync,
	visitorKeys,
} from "oxc-parser";
import { type CompilationOutcome, transformSync } from "oxc-transform-react";
import { designSourceFiles } from "./designSources";
import { type GeneratedFile, normalizeEol, writeOrCheck } from "./generatedFiles";

// Must match the `compiler` options in vite.config.ts.
const COMPILER_OPTIONS = {};

const WEB_ROOT = resolve(import.meta.dir, "..");
const BASELINE = resolve(import.meta.dir, "compiler-census.baseline.txt");
const EXCLUDED = /\.(test|spec|stories)\.[tj]sx?$/;

interface Bailout {
	file: string;
	line: number;
	fnName: string;
	kind: Exclude<CompilationOutcome["kind"], "compiled">;
	reason: string;
}

interface FileResult {
	compiled: number;
	bailouts: Bailout[];
	diagnostics: string[];
}

function bindingName(node: Node, ancestors: Node[]): string | null {
	const parent = ancestors.at(-1);
	if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier")
		return parent.id.name;
	if (parent?.type === "Property" && !parent.computed && parent.key.type === "Identifier")
		return parent.key.name;
	if (parent?.type === "ExportDefaultDeclaration") return "default";
	if (parent?.type === "CallExpression" && parent.callee !== node) {
		return bindingName(parent, ancestors.slice(0, -1));
	}
	return null;
}

function isFunction(node: Node): node is FunctionNode | ArrowFunctionExpression {
	return (
		node.type === "FunctionDeclaration" ||
		node.type === "FunctionExpression" ||
		node.type === "ArrowFunctionExpression"
	);
}

function ownName(node: FunctionNode | ArrowFunctionExpression, ancestors: Node[]): string | null {
	if (node.type === "FunctionDeclaration" && node.id) return node.id.name;
	const binding = bindingName(node, ancestors);
	if (binding) return binding;
	if (node.id) return node.id.name;
	const parent = ancestors.at(-1);
	if (parent?.type === "CallExpression" && parent.callee.type === "Identifier") {
		return `${parent.callee.name}(…)`;
	}
	return null;
}

function childNodes(node: Node): Node[] {
	return (visitorKeys[node.type] ?? [])
		.flatMap((key) => Reflect.get(node, key))
		.filter((child) => child !== null && child !== undefined);
}

function collectFunctionNames(program: Program) {
	const names = new Map<number, string>();
	const visit = (node: Node, ancestors: Node[], owners: string[]) => {
		let inner = owners;
		if (isFunction(node)) {
			const own = ownName(node, ancestors);
			names.set(node.start, [...owners, own ?? "<anonymous>"].join("."));
			if (own) inner = [...owners, own];
		}
		for (const child of childNodes(node)) visit(child, [...ancestors, node], inner);
	};
	visit(program, [], []);
	return names;
}

export function censusFile(absPath: string, code: string): FileResult {
	const file = relative(WEB_ROOT, absPath);
	const result = transformSync(absPath, code, {
		reactCompiler: {
			...COMPILER_OPTIONS,
			reportCompilationOutcomes: true,
			reportDiagnostics: true,
		},
	});
	const diagnostics = result.errors.map((error) => error.codeframe ?? error.message);
	if (result.fatal) {
		throw new Error(`compiler-census: could not compile ${file}\n${diagnostics.join("\n")}`);
	}
	const outcomes = result.compilationOutcomes ?? [];
	if (outcomes.length === 0) return { compiled: 0, bailouts: [], diagnostics };

	const names = collectFunctionNames(parseSync(absPath, code).program);
	const units = new Set<string>();
	const bailouts: Bailout[] = [];
	for (const { start, kind, reason } of outcomes) {
		const fnName = names.get(start);
		if (!fnName) throw new Error(`compiler-census: ${file} has no function at offset ${start}`);
		if (units.has(fnName)) {
			throw new Error(
				`compiler-census: ${file} has two compiler units named ${fnName}; rename one so the baseline can tell them apart`,
			);
		}
		units.add(fnName);
		if (kind === "compiled") continue;
		const line = code.slice(0, start).split("\n").length;
		bailouts.push({ file, line, fnName, kind, reason: reason ?? kind });
	}
	return { compiled: outcomes.length - bailouts.length, bailouts, diagnostics };
}

function countBy(items: Bailout[], key: (b: Bailout) => string) {
	const counts = new Map<string, number>();
	for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function runCensus() {
	const files = designSourceFiles().filter((file) => /\.tsx?$/.test(file) && !EXCLUDED.test(file));
	const results = files.map((file) => censusFile(file, readFileSync(file, "utf8")));
	const bailouts = results.flatMap((r) => r.bailouts);
	return {
		options: COMPILER_OPTIONS,
		filesScanned: files.length,
		compiled: results.reduce((sum, r) => sum + r.compiled, 0),
		byReason: Object.fromEntries(countBy(bailouts, (b) => b.reason)),
		byFile: Object.fromEntries(countBy(bailouts, (b) => b.file)),
		bailouts,
		diagnostics: results.flatMap((r) => r.diagnostics),
	};
}

function printHuman(census: ReturnType<typeof runCensus>) {
	for (const diagnostic of census.diagnostics) console.log(diagnostic);
	for (const b of census.bailouts) {
		console.log(`${b.file}:${b.line}: [${b.fnName}] ${b.kind}: ${b.reason}`);
	}
	console.log("");
	console.log(
		`compiler-census: ${census.bailouts.length} functions not compiled across ${Object.keys(census.byFile).length} files; ${census.compiled} functions compiled; ${census.filesScanned} files scanned`,
	);
	for (const [reason, count] of Object.entries(census.byReason)) {
		console.log(`  ${reason}: ${count}`);
	}
}

export function baselineEntries(bailouts: Bailout[]) {
	return bailouts.map((b) => `${b.file.split(sep).join("/")} ${b.fnName}`).sort();
}

function reportDrift({ path, content }: GeneratedFile) {
	const lines = (text: string) => new Set(normalizeEol(text).split("\n").filter(Boolean));
	const committed = lines(existsSync(path) ? readFileSync(path, "utf8") : "");
	const current = lines(content);
	for (const fn of current) {
		if (!committed.has(fn)) console.error(`compiler-census: new bail-out: ${fn}`);
	}
	for (const fn of committed) {
		if (!current.has(fn)) console.error(`compiler-census: now compiles: ${fn}`);
	}
}

if (import.meta.main) {
	const census = runCensus();
	const check = process.argv.includes("--check");
	if (process.argv.includes("--json")) console.log(JSON.stringify(census, null, 2));
	else if (check || process.argv.includes("--write")) {
		const output = {
			path: BASELINE,
			content: `${baselineEntries(census.bailouts).join("\n")}\n`,
		};
		if (check) reportDrift(output);
		writeOrCheck({ label: "compiler:census", version: "1", outputs: [output], check });
	} else printHuman(census);
}
