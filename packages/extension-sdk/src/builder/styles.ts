import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { __unstable__loadDesignSystem, compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { ExtensionBuildError } from "./errors";
import { toPosix } from "./paths";

const require = createRequire(import.meta.url);

export const PREFIX_PATTERN = /^[a-z]+$/;

export interface StylesOptions {
	root: string;
	sourceDir: string;
	prefix: string | null;
	css: string | undefined;
	outFile: string;
	minify: boolean;
	assetsDir: URL;
	/** Classes of the app's shared components, for a sheet without a prefix. */
	hostClasses?: readonly string[] | undefined;
}

function cssString(path: string): string {
	return JSON.stringify(path.replaceAll("\\", "/"));
}

export function stylesheetInput({
	root,
	sourceDir,
	prefix,
	css,
	assetsDir,
}: Omit<StylesOptions, "outFile" | "minify" | "hostClasses">): string {
	const template = readFileSync(new URL("extension.css", assetsDir), "utf8");
	const source = toPosix(relative(root, sourceDir)) || ".";
	const input = template
		.replace(`"tailwindcss/theme.css"`, cssString(require.resolve("tailwindcss/theme.css")))
		.replace(
			`"@thinkrail/extension-sdk/theme.css"`,
			cssString(fileURLToPath(new URL("thinkrail-theme.css", assetsDir))),
		)
		.replace(`"tailwindcss/utilities.css"`, cssString(require.resolve("tailwindcss/utilities.css")))
		.replace("prefix(extprefix)", prefix ? `prefix(${prefix})` : "")
		.replace("layer(utilities)", prefix ? "layer(utilities)" : "layer(utilities.extensions)")
		.replace(`@source "./web";`, `@source ${cssString(`./${source}`)};`);
	return css ? `${input}@import ${cssString(css)};\n` : input;
}

/**
 * For each class of the extension, the last class of the app's components before it in Tailwind's order.
 * An extension can pass `md:px-24` to a button that has `px-8`; without `px-8` in the sheet, nothing
 * would tell the app that the new class comes after it.
 */
async function precedingHostClasses(
	input: string,
	base: string,
	own: readonly string[],
	host: readonly string[],
): Promise<string[]> {
	const design = await __unstable__loadDesignSystem(input, { base });
	const owned = new Set(own);
	const ordered = design
		.getClassOrder([...new Set([...own, ...host])])
		.flatMap(([name, order]) => (order === null ? [] : [{ name, order }]))
		.sort((left, right) => (left.order < right.order ? -1 : left.order > right.order ? 1 : 0));
	const preceding = new Set<string>();
	let last: string | undefined;
	for (const { name } of ordered) {
		if (!owned.has(name)) last = name;
		else if (last !== undefined) preceding.add(last);
	}
	return [...preceding];
}

export async function buildStylesheet(options: StylesOptions) {
	const input = stylesheetInput(options);
	let compiled: Awaited<ReturnType<typeof compile>>;
	const dependencies: string[] = [];
	try {
		compiled = await compile(input, {
			base: options.root,
			onDependency(path) {
				dependencies.push(path);
			},
		});
	} catch (error) {
		throw new ExtensionBuildError(
			`building the stylesheet failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const scanner = new Scanner({ sources: compiled.sources });
	const own = scanner.scan();
	const built = compiled.build(
		options.hostClasses
			? [...own, ...(await precedingHostClasses(input, options.root, own, options.hostClasses))]
			: own,
	);
	const { code } = optimize(built, { minify: options.minify });
	await mkdir(dirname(options.outFile), { recursive: true });
	await writeFile(options.outFile, code);
	return { dependencies };
}
