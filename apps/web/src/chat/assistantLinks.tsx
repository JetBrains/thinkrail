import { memo, type ReactNode, useMemo } from "react";
import { type Components, defaultUrlTransform } from "react-markdown";
import {
	hasUriScheme,
	isWindowsAbsolutePath,
	type OpenChatFile,
	workspaceFileTarget,
} from "./fileTargets";
import { BlockMarkdown } from "./Markdown";

interface FileLocation {
	path: string;
	line?: number;
}

function decodeFileLocation(value: string): FileLocation | null {
	const [encodedPath] = value.split(/[?#]/, 1);
	if (!encodedPath) return null;
	const suffix = /^(.+?):(\d+)(?::\d+)?$/.exec(encodedPath);
	if (suffix) {
		const path = decodeURIComponent(suffix[1] ?? "");
		const line = Number(suffix[2]);
		if (
			/[./\\]/.test(path) &&
			Number.isSafeInteger(line) &&
			line > 0 &&
			(!hasUriScheme(path) || isWindowsAbsolutePath(path))
		) {
			return { path, line };
		}
	}
	return { path: decodeURIComponent(encodedPath) };
}

export function assistantUrlTransform(
	value: string,
	property: string,
	node: { tagName: string },
): string {
	if (property === "href" && node.tagName === "a") {
		try {
			if (
				isWindowsAbsolutePath(decodeURIComponent(value)) ||
				decodeFileLocation(value)?.line !== undefined
			) {
				return value;
			}
		} catch {
			return defaultUrlTransform(value);
		}
	}
	return defaultUrlTransform(value);
}

interface MarkdownNode {
	type: string;
	url?: string;
	children?: MarkdownNode[];
	position?: { start: { offset?: number }; end: { offset?: number } };
}

const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]+:/;

function writtenDestination(source: string, node: MarkdownNode): string | null {
	const start = node.position?.start.offset;
	const end = node.position?.end.offset;
	if (start === undefined || end === undefined || source[start] !== "[") return null;
	let from: number;
	let to = end;
	if (node.type === "link") {
		const labelEnd = node.children?.at(-1)?.position?.end.offset ?? start + 1;
		if (source.slice(labelEnd, labelEnd + 2) !== "](" || source[end - 1] !== ")") return null;
		from = labelEnd + 2;
		to = end - 1;
	} else {
		const labelEnd = source.indexOf("]:", start);
		if (labelEnd < 0 || labelEnd >= end) return null;
		from = labelEnd + 2;
	}
	const rest = source.slice(from, to).trimStart();
	if (rest.startsWith("<")) {
		const close = rest.indexOf(">");
		return close < 0 ? null : rest.slice(1, close);
	}
	return rest.split(/\s/, 1)[0] || null;
}

export function remarkWrittenPathDestinations() {
	return (tree: MarkdownNode, file: { value?: unknown }) => {
		const source = String(file.value ?? "");
		const visit = (node: MarkdownNode) => {
			if (node.type === "link" || node.type === "definition") {
				const written = writtenDestination(source, node);
				if (written?.includes("\\") && !URL_SCHEME.test(written)) node.url = written;
			}
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
	};
}

const ASSISTANT_REMARK_PLUGINS = [remarkWrittenPathDestinations];

export function assistantFileTarget(
	href: string | undefined,
	workspaceRoot: string | undefined,
): FileLocation | null {
	const candidate = href?.trim();
	if (!candidate || !workspaceRoot || candidate.startsWith("#") || candidate.startsWith("//")) {
		return null;
	}
	try {
		const location = decodeFileLocation(candidate);
		if (!location) return null;
		const path = workspaceFileTarget(location.path, workspaceRoot);
		return path ? { ...location, path } : null;
	} catch {
		return null;
	}
}

function AssistantLink({
	href,
	children,
	workspaceRoot,
	onOpenFile,
}: {
	href?: string | undefined;
	children?: ReactNode;
	workspaceRoot?: string | undefined;
	onOpenFile?: OpenChatFile | undefined;
}) {
	const target = assistantFileTarget(href, workspaceRoot);
	if (!target || !onOpenFile) {
		const safeHref = href === undefined ? undefined : defaultUrlTransform(href);
		if (!safeHref) return <span>{children}</span>;
		return (
			<a href={safeHref} target="_blank" rel="noopener noreferrer">
				{children}
			</a>
		);
	}
	return (
		<button
			type="button"
			data-testid="chat-file-link"
			data-path={target.path}
			onClick={() => onOpenFile(target.path, target.line)}
			className="cursor-pointer text-left text-primary underline"
		>
			{children}
		</button>
	);
}

export const AssistantMarkdown = memo(function AssistantMarkdown({
	text,
	workspaceRoot,
	onOpenFile,
}: {
	text: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: OpenChatFile | undefined;
}) {
	const components = useMemo<Components>(
		() => ({
			a: ({ href, children }) => (
				<AssistantLink href={href} workspaceRoot={workspaceRoot} onOpenFile={onOpenFile}>
					{children}
				</AssistantLink>
			),
		}),
		[workspaceRoot, onOpenFile],
	);
	return (
		<BlockMarkdown
			text={text}
			wideBlocks
			remarkPlugins={ASSISTANT_REMARK_PLUGINS}
			urlTransform={assistantUrlTransform}
			components={components}
		/>
	);
});
