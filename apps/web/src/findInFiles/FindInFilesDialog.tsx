import { RiFileTextLine, RiSearchLine, RiWifiOffLine } from "@remixicon/react";
import type { SearchContext, TextSearchFile } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Dialog, DialogContent, DialogTitle } from "@thinkrail/ui/dialog";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { cn } from "@thinkrail/ui/utils";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef } from "react";
import { KeyHint } from "../components/KeyHint";
import { highlightRanges } from "../components/MatchHighlight";
import { LOCAL_KEY_DEFAULTS } from "../keybindings";
import { hasPlatformModifier } from "../lib";
import { contextKeyOf, requestKeyOf, runTextSearch, wasRequested } from "./runner";
import {
	closeFindInFiles,
	type FindInFilesSelection,
	selectFindInFilesMatch,
	setFindInFilesQuery,
	toggleFindInFilesCase,
	toggleFindInFilesWord,
	useFindInFiles,
} from "./state";

export interface FindInFilesTarget {
	projectId: string;
	workspaceId: string;
	path: string;
	line: number;
	column: number;
	length: number;
}

export type FindInFilesHostState = "ready" | "offline" | "unsupported";

export interface FindInFilesDialogProps {
	context: SearchContext | null;
	scopeLabel: string | null;
	host: FindInFilesHostState;
	connection: number;
	onOpen: (target: FindInFilesTarget, keep: boolean) => void;
	renderPreview: (target: FindInFilesTarget) => ReactNode;
}

const DEBOUNCE_MS = 150;

interface MatchRow {
	path: string;
	line: number;
	column: number;
	length: number;
	text: string;
	ranges: readonly (readonly [number, number])[];
}

function flatten(files: readonly TextSearchFile[]): MatchRow[] {
	return files.flatMap((file) => file.matches.map((match) => ({ path: file.path, ...match })));
}

interface FileGroup {
	path: string;
	start: number;
	rows: MatchRow[];
}

function groupRows(rows: readonly MatchRow[]): FileGroup[] {
	const groups: FileGroup[] = [];
	rows.forEach((row, index) => {
		const last = groups[groups.length - 1];
		if (last?.path === row.path) last.rows.push(row);
		else groups.push({ path: row.path, start: index, rows: [row] });
	});
	return groups;
}

const RESULTS_ID = "find-in-files-results";
const optionId = (index: number) => `find-in-files-option-${index}`;

function sameSelection(row: MatchRow, selected: FindInFilesSelection | null): boolean {
	return selected !== null && row.path === selected.path && row.line === selected.line;
}

function splitPath(path: string): { name: string; dir: string } {
	const slash = path.lastIndexOf("/");
	return slash === -1
		? { name: path, dir: "" }
		: { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

export function FindInFilesDialog(props: FindInFilesDialogProps) {
	const t = useT();
	const open = useFindInFiles((state) => state.open);
	const keys = useLocalKeys("findInFiles", LOCAL_KEY_DEFAULTS.findInFiles);
	return (
		<Dialog open={open} onOpenChange={(next) => (next ? undefined : closeFindInFiles())}>
			<DialogContent
				size="palette"
				hideClose
				data-testid="find-in-files"
				aria-describedby={undefined}
				className="top-[10vh] gap-0 p-0"
				onEscapeKeyDown={(event) => {
					if (keys.match(event) !== null) event.preventDefault();
				}}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					const input = document.querySelector<HTMLInputElement>(
						'[data-testid="find-in-files-input"]',
					);
					input?.focus();
					input?.select();
				}}
			>
				<DialogTitle className="sr-only">{t("findInFiles.title")}</DialogTitle>
				{open ? <FindInFilesBody {...props} /> : null}
			</DialogContent>
		</Dialog>
	);
}

function FindInFilesBody({
	context,
	scopeLabel,
	host,
	connection,
	onOpen,
	renderPreview,
}: FindInFilesDialogProps) {
	const t = useT();
	const keys = useLocalKeys("findInFiles", LOCAL_KEY_DEFAULTS.findInFiles);
	const query = useFindInFiles((state) => state.query);
	const caseSensitive = useFindInFiles((state) => state.caseSensitive);
	const wholeWord = useFindInFiles((state) => state.wholeWord);
	const searching = useFindInFiles((state) => state.searching);
	const failed = useFindInFiles((state) => state.failed);
	const results = useFindInFiles((state) => state.results);
	const selected = useFindInFiles((state) => state.selected);
	const listRef = useRef<HTMLDivElement>(null);
	const contextKey = context ? contextKeyOf(context) : "";

	useEffect(() => {
		if (!context || host !== "ready") return;
		const request = { query, caseSensitive, wholeWord, context };
		if (wasRequested(requestKeyOf(request), connection)) return;
		const timer = setTimeout(() => runTextSearch(request, connection), DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [query, caseSensitive, wholeWord, context, host, connection]);

	const current = results && results.contextKey === contextKey ? results : null;
	const rows = useMemo(() => flatten(current?.files ?? []), [current]);
	const groups = useMemo(() => groupRows(rows), [rows]);
	const selectedIndex = Math.max(
		0,
		rows.findIndex((row) => sameSelection(row, selected)),
	);
	const selectedRow = rows[selectedIndex];
	const root = current?.root ?? null;
	const target = (row: MatchRow): FindInFilesTarget | null =>
		root
			? {
					projectId: root.projectId,
					workspaceId: root.workspaceId,
					path: row.path,
					line: row.line,
					column: row.column,
					length: row.length,
				}
			: null;

	useEffect(() => {
		if (!selectedRow) return;
		const element = listRef.current?.querySelector<HTMLElement>(
			`[data-match-key="${CSS.escape(`${selectedRow.path}:${selectedRow.line}`)}"]`,
		);
		element?.scrollIntoView({ block: "nearest" });
	}, [selectedRow]);

	const select = (index: number) => {
		const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
		if (row) selectFindInFilesMatch({ path: row.path, line: row.line });
	};
	const openRow = (row: MatchRow | undefined, keep: boolean) => {
		const next = row ? target(row) : null;
		if (!next) return;
		closeFindInFiles();
		onOpen(next, keep);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (isImeComposing(event.nativeEvent)) return;
		const local = keys.match(event.nativeEvent);
		if (local === "findInFiles.openKept") {
			event.preventDefault();
			openRow(selectedRow, true);
			return;
		}
		if (local === "findInFiles.matchCase") {
			event.preventDefault();
			toggleFindInFilesCase();
			return;
		}
		if (local === "findInFiles.wholeWord") {
			event.preventDefault();
			toggleFindInFilesWord();
			return;
		}
		if (local !== null || event.altKey || event.ctrlKey || event.metaKey) return;
		if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.shiftKey) {
			event.preventDefault();
			select(selectedIndex + (event.key === "ArrowDown" ? 1 : -1));
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			openRow(selectedRow, false);
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			closeFindInFiles();
		}
	};

	const status: ReactNode = !context ? (
		t("findInFiles.noWorkspace")
	) : host !== "ready" ? (
		<span className="flex items-center gap-4 text-feedback-warning">
			<RiWifiOffLine aria-hidden className="size-14" />
			{t(host === "offline" ? "findInFiles.offline" : "findInFiles.olderHost")}
		</span>
	) : failed ? (
		<span className="text-feedback-error">{t("findInFiles.failed")}</span>
	) : current?.done ? (
		t("findInFiles.counts", {
			matches: t("findInFiles.matches", { count: current.done.lines }),
			files: t("findInFiles.files", { count: current.done.files }),
		})
	) : searching ? (
		t("findInFiles.searching")
	) : null;
	const previewTarget = selectedRow ? target(selectedRow) : null;

	return (
		<div
			data-testid="find-in-files-body"
			className="flex max-h-[min(80vh,760px)] w-[min(60rem,calc(100vw-32px))] flex-col rounded-lg"
		>
			<div className="flex h-48 shrink-0 items-center gap-8 border-border-muted border-b px-16">
				<RiSearchLine aria-hidden className="size-16 shrink-0 text-text-muted" />
				<input
					data-testid="find-in-files-input"
					role="combobox"
					aria-expanded="true"
					aria-controls={RESULTS_ID}
					aria-autocomplete="list"
					aria-activedescendant={selectedRow ? optionId(selectedIndex) : undefined}
					aria-label={t("findInFiles.title")}
					autoComplete="off"
					spellCheck={false}
					value={query}
					placeholder={t("findInFiles.placeholder")}
					onChange={(event) => setFindInFilesQuery(event.target.value)}
					onKeyDown={onKeyDown}
					className="h-full min-w-0 flex-1 bg-transparent tr-code-text text-text-default outline-none placeholder:text-text-subtle"
				/>
				<ToggleButton
					testId="find-in-files-case"
					label={t("findInFiles.caseSensitive")}
					pressed={caseSensitive}
					onToggle={toggleFindInFilesCase}
				>
					{t("findInFiles.caseToggle")}
				</ToggleButton>
				<ToggleButton
					testId="find-in-files-word"
					label={t("findInFiles.wholeWord")}
					pressed={wholeWord}
					onToggle={toggleFindInFilesWord}
				>
					{t("findInFiles.wordToggle")}
				</ToggleButton>
			</div>
			<div className="flex h-32 shrink-0 items-center gap-8 border-border-muted border-b px-16 tr-text-metadata text-text-subtle">
				{scopeLabel ? (
					<span data-testid="find-in-files-scope" className="truncate">
						{t("findInFiles.scope", { workspace: scopeLabel })}
					</span>
				) : null}
				<span
					data-testid="find-in-files-status"
					role="status"
					aria-live="polite"
					className="ml-auto shrink-0"
				>
					{status}
				</span>
			</div>
			{current?.done?.reason === "limit" || current?.done?.reason === "file-limit" ? (
				<p
					data-testid="find-in-files-limit"
					role="status"
					className="shrink-0 border-border-muted border-b bg-feedback-warning-subtle px-16 py-4 tr-text-metadata text-feedback-warning"
				>
					{current.done.reason === "file-limit"
						? t("findInFiles.fileLimit")
						: t("findInFiles.limit", { count: current.done.lines })}
				</p>
			) : null}
			<div
				ref={listRef}
				id={RESULTS_ID}
				data-testid="find-in-files-results"
				role="listbox"
				aria-label={t("findInFiles.title")}
				className="min-h-0 flex-1 overflow-y-auto px-8 py-4"
			>
				{rows.length === 0 && current?.done?.reason === "complete" && scopeLabel ? (
					<p
						data-testid="find-in-files-empty"
						className="px-8 py-16 text-center text-text-muted tr-text-ui"
					>
						{t("findInFiles.nothing", { workspace: scopeLabel })}
					</p>
				) : null}
				{groups.map((group) => {
					const { name, dir } = splitPath(group.path);
					const headerId = `find-in-files-file-${group.start}`;
					return (
						<fieldset
							key={group.path}
							aria-labelledby={headerId}
							className="m-0 min-w-0 border-0 p-0"
						>
							<div
								id={headerId}
								role="presentation"
								data-testid="find-in-files-file"
								data-path={group.path}
								className="mt-8 flex h-panel-row items-center gap-8 px-8 tr-text-ui"
							>
								<RiFileTextLine aria-hidden className="size-14 shrink-0 text-text-muted" />
								<span className="shrink-0 text-text-default">{name}</span>
								<span className="min-w-0 truncate tr-code-text-small text-text-subtle">{dir}</span>
								<span className="ml-auto shrink-0 tr-text-metadata text-text-subtle">
									{group.rows.length}
								</span>
							</div>
							{group.rows.map((row, offset) => {
								const index = group.start + offset;
								const isSelected = index === selectedIndex;
								return (
									<div
										key={`${row.path}:${row.line}`}
										id={optionId(index)}
										role="option"
										tabIndex={-1}
										aria-selected={isSelected}
										data-testid="find-in-files-match"
										data-match-key={`${row.path}:${row.line}`}
										data-path={row.path}
										data-line={row.line}
										onMouseMove={isSelected ? undefined : () => select(index)}
										onMouseDown={(event) => event.preventDefault()}
										onClick={(event) => openRow(row, hasPlatformModifier(event.nativeEvent))}
										onKeyDown={(event) => {
											const local = keys.match(event.nativeEvent);
											const kept = local === "findInFiles.openKept";
											const plain =
												local === null &&
												!event.altKey &&
												!event.ctrlKey &&
												!event.metaKey &&
												!event.shiftKey;
											if (kept || (plain && (event.key === "Enter" || event.key === " "))) {
												event.preventDefault();
												openRow(row, kept);
											}
										}}
										className={cn(
											"flex min-h-panel-row cursor-pointer items-center gap-12 rounded-sm pr-8 pl-24 tr-code-text",
											isSelected ? "bg-control-bg-selected text-text-default" : "text-text-muted",
										)}
									>
										<span className="w-40 shrink-0 text-right text-text-subtle">{row.line}</span>
										<span className="min-w-0 truncate whitespace-pre">
											{highlightRanges(row.text, row.ranges)}
										</span>
									</div>
								);
							})}
						</fieldset>
					);
				})}
			</div>
			{previewTarget ? (
				<div
					data-testid="find-in-files-preview"
					className="h-[min(14rem,30vh)] shrink-0 border-border-muted border-t"
				>
					{renderPreview(previewTarget)}
				</div>
			) : null}
			<footer className="flex h-32 shrink-0 items-center border-border-muted border-t px-16 tr-text-metadata text-text-subtle">
				<div className="@container flex h-16 min-w-0 flex-1 flex-wrap gap-x-12 overflow-hidden">
					<KeyHint keys={["↑", "↓"]} label={t("findInFiles.hint.move")} />
					<KeyHint keys={["↵"]} label={t("findInFiles.hint.open")} />
					<KeyHint keys={keys.caps("findInFiles.openKept")} label={t("findInFiles.hint.keep")} />
					<KeyHint
						keys={keys.caps("findInFiles.matchCase")}
						label={t("findInFiles.caseSensitive")}
					/>
					<KeyHint keys={keys.caps("findInFiles.wholeWord")} label={t("findInFiles.wholeWord")} />
				</div>
			</footer>
		</div>
	);
}

function ToggleButton({
	testId,
	label,
	pressed,
	onToggle,
	children,
}: {
	testId: string;
	label: string;
	pressed: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			tabIndex={-1}
			data-testid={testId}
			aria-label={label}
			aria-pressed={pressed}
			title={label}
			onMouseDown={(event) => event.preventDefault()}
			onClick={onToggle}
			className={cn(
				"inline-flex h-24 min-w-24 shrink-0 items-center justify-center rounded-sm border px-4 tr-code-text-small",
				pressed
					? "border-primary text-primary"
					: "border-border-default text-text-muted hover:bg-control-bg-hovered",
			)}
		>
			{children}
		</button>
	);
}
