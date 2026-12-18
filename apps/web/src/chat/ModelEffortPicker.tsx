import {
	RiBracesLine as Braces,
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
	RiCpuLine as Chip,
	RiFireLine as Fire,
	RiFlashlightLine as Flash,
	RiContrastDrop2Line as HalfDrop,
	RiInfinityLine as InfinityMark,
	RiKey2Line as Key,
	RiLeafLine as Leaf,
	RiPushpin2Line as Pin,
	RiRefreshLine as RefreshCw,
	type RemixiconComponentType,
	RiSparklingLine as Sparkle,
	RiSparkling2Line as Sparkles,
	RiStarFill as StarFill,
	RiStarLine as StarLine,
	RiZzzLine as Zzz,
} from "@remixicon/react";
import {
	type ModelDefault,
	sameModel,
	type ThinkingLevel,
	type WireModel,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@thinkrail/ui/command";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import {
	type CSSProperties,
	forwardRef,
	type KeyboardEvent,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { CopyButton } from "./CopyButton";
import { EffortFrame, EffortRing, ModelEffortPill, TONE_TEXT } from "./ModelEffortLabel";
import {
	CENTRAL_KIND_TAG,
	COSTLY_LEVELS,
	costLabel,
	describeAuth,
	formatContext,
	groupByProvider,
	kindLabel,
	LEVEL_HINT,
	LEVEL_LABEL,
	type LevelTone,
	levelPosition,
	levelTone,
	trailingLevel,
} from "./modelPicker";
import { ProviderGlyph } from "./ProviderGlyph";
import {
	GROUPED_ROW,
	type GroupExpansion,
	groupRowValue,
	initialGroupExpansion,
	NO_MODELS_HINT,
	type PickerGroup,
	PROVIDER_GROUP,
	pickerEmptyState,
	pickerFilter,
	pickerGroups,
	rowValue,
	toggleGroup,
} from "./pickerGroups";
import type { ModelPreferences } from "./useModelPreferences";

export interface ModelEffortPickerHandle {
	open: (query?: string) => void;
	focus: () => void;
}

export interface DefaultPairOption {
	resolved: ModelDefault | null;
	active: boolean;
	onSelect: () => void;
}

export interface ModelSelection {
	model: WireModel;
	level?: ThinkingLevel;
}

interface PickerProps {
	models: WireModel[];
	current: WireModel | null;
	onSelect: (selection: ModelSelection) => void;
	refreshing: boolean;
	onRefresh: (force: boolean) => void;
	preferences: ModelPreferences;
	defaultOption?: DefaultPairOption;
	container?: HTMLElement | null;
	className?: string;
	canSetDefault?: boolean;
	tabIndex?: number;
	fitContainer?: boolean;
	onTriggerKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
	variant?: "pill" | "bubble";
	frame?: number;
	testId?: string;
	onOpenChange?: (open: boolean) => void;
}

export type ModelEffortPickerProps = PickerProps &
	(
		| { modelOnly?: never; level: ThinkingLevel; onSelectLevel: (level: ThinkingLevel) => void }
		| {
				modelOnly: {
					label: string;
					sources: { id: string; label: string; active: boolean; onSelect: () => void }[];
				};
				level?: never;
				onSelectLevel?: never;
				defaultOption?: never;
				canSetDefault?: false;
				variant?: "pill";
		  }
	);

const PILL_TRIGGER =
	"flex h-32 min-w-0 items-center gap-8 rounded-sm px-8 tr-text-ui text-text-default transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[open=true]:bg-control-bg-selected";
const BUBBLE_TRIGGER =
	"relative flex shrink-0 items-center justify-center rounded-md transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[open=true]:bg-control-bg-selected";

const FIT_PADDING = 8;
const DEFAULT_PAIR_ROW = "default:pair";

function modelDescription(t: Translator, model: WireModel): string {
	return [model.name, `${model.provider}/${model.id}`, describeAuth(t, model)]
		.filter(Boolean)
		.join("\n");
}

function rowKeywords(model: WireModel): string[] {
	return [model.name, model.id, model.provider, ...model.thinkingLevels];
}

function groupRow(model: WireModel) {
	return { value: rowValue("all", model), keywords: rowKeywords(model) };
}

function hasKindGlyph(model: WireModel): boolean {
	return model.auth !== undefined && model.auth.kind !== "other";
}

function KindGlyph({ model, className }: { model: WireModel; className?: string }) {
	switch (model.auth?.kind) {
		case "api-key":
			return <Key className={cn("size-12 shrink-0", className)} />;
		case "oauth":
			return <InfinityMark className={cn("size-12 shrink-0", className)} />;
		case "env":
			return <Braces className={cn("size-12 shrink-0", className)} />;
		case "central":
			return (
				<span
					className={cn(
						"inline-flex h-14 shrink-0 items-center rounded-sm border border-control-border-active px-2 tr-code-text-small leading-none",
						className,
					)}
				>
					{CENTRAL_KIND_TAG}
				</span>
			);
		default:
			return null;
	}
}

const TONE_SEGMENT: Record<`${LevelTone}>${LevelTone}`, string> = {
	"cool>cool": "bg-feedback-info",
	"cool>accent": "bg-[linear-gradient(90deg,var(--feedback-info),var(--primary))]",
	"cool>hot": "bg-[linear-gradient(90deg,var(--feedback-info),var(--feedback-warning))]",
	"accent>cool": "bg-primary",
	"accent>accent": "bg-primary",
	"accent>hot": "bg-[linear-gradient(90deg,var(--primary),var(--feedback-warning))]",
	"hot>cool": "bg-feedback-warning",
	"hot>accent": "bg-feedback-warning",
	"hot>hot": "bg-feedback-warning",
};

const LEVEL_GLYPH: Record<ThinkingLevel, RemixiconComponentType> = {
	off: Zzz,
	minimal: Leaf,
	low: Flash,
	medium: HalfDrop,
	high: Sparkles,
	xhigh: Sparkle,
	max: Fire,
};

function EffortSlider({
	model,
	level,
	defaultLevel,
	onSelectLevel,
}: {
	model: WireModel;
	level: ThinkingLevel;
	defaultLevel: ThinkingLevel | undefined;
	onSelectLevel: (level: ThinkingLevel) => void;
}) {
	const t = useT();
	const levels = model.thinkingLevels;
	const index = levels.indexOf(level);
	const Glyph = LEVEL_GLYPH[level];
	return (
		<div
			data-testid="thinking-section"
			className="flex shrink-0 flex-col gap-4 border-border-default border-t px-12 pt-8 pb-4"
		>
			<div className="flex items-center gap-4 text-text-muted tr-text-metadata">
				<span>{t("chat.modelPicker.effort")}</span>
				<span aria-hidden>·</span>
				<span className="truncate">{model.name}</span>
			</div>
			<div
				className="relative h-32"
				style={{ "--effort": `${levelPosition(level, levels)}%` } as CSSProperties}
			>
				<div
					aria-hidden
					className="pointer-events-none absolute inset-x-0 top-8 h-14 overflow-hidden rounded-full border border-control-border-default bg-control-bg"
				>
					<div className="absolute inset-0 flex transition-[clip-path] duration-500 ease-[cubic-bezier(0.34,1.3,0.64,1)] [clip-path:inset(0_calc(100%-var(--effort))_0_0_round_999px)] motion-reduce:transition-none">
						{levels.map((next, i) => {
							const from = levels[i - 1];
							return from ? (
								<span
									key={next}
									className={cn("flex-1", TONE_SEGMENT[`${levelTone(from)}>${levelTone(next)}`])}
								/>
							) : null;
						})}
					</div>
				</div>
				<input
					type="range"
					min={0}
					max={levels.length - 1}
					step={1}
					value={Math.max(0, index)}
					aria-label={t("chat.modelPicker.effortFor", { model: model.name })}
					aria-valuetext={t(LEVEL_LABEL[level])}
					data-testid="thinking-slider"
					onChange={(event) => {
						const next = levels[Number(event.target.value)];
						if (next && next !== level) onSelectLevel(next);
					}}
					className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0"
				/>
				<div
					aria-hidden
					className="pointer-events-none absolute top-2 left-[clamp(32px,var(--effort),calc(100%-32px))] flex h-24 min-w-64 -translate-x-1/2 items-center justify-center gap-4 rounded-full border border-control-border-active bg-container-elevated-bg px-8 text-text-default tr-text-label-pill capitalize shadow-[var(--shadow-sm)] transition-[left] duration-500 ease-[cubic-bezier(0.34,1.56,0.64,1)] peer-focus-visible:focus-ring motion-reduce:transition-none"
				>
					<Glyph className={cn("size-12 shrink-0", TONE_TEXT[levelTone(level)])} />
					{t(LEVEL_LABEL[level])}
				</div>
			</div>
			<div className="flex justify-between px-2">
				{levels.map((candidate, i) => {
					const active = candidate === level;
					return (
						<span
							key={candidate}
							className={cn(
								"flex w-0",
								i === 0
									? "justify-start"
									: i === levels.length - 1
										? "justify-end"
										: "justify-center",
							)}
						>
							<button
								type="button"
								data-testid="thinking-option"
								data-level={candidate}
								aria-pressed={active}
								onClick={() => onSelectLevel(candidate)}
								className={cn(
									"relative rounded-sm px-4 py-2 tr-text-metadata capitalize transition-colors focus-visible:focus-ring",
									active ? "text-text-default" : "text-text-subtle hover:text-text-muted",
								)}
							>
								{t(LEVEL_LABEL[candidate])}
								{candidate === defaultLevel ? (
									<span
										aria-hidden
										className="-bottom-2 -translate-x-1/2 absolute left-1/2 size-4 rounded-full bg-primary-muted"
									/>
								) : null}
							</button>
						</span>
					);
				})}
			</div>
			<div className="flex items-center gap-8 text-text-subtle tr-text-metadata">
				<span className="truncate">{t(LEVEL_HINT[level])}</span>
				{COSTLY_LEVELS.has(level) ? (
					<span className="flex shrink-0 items-center gap-4 text-feedback-warning">
						<Flash className="size-12" />
						{t("chat.modelPicker.costlyWarning")}
					</span>
				) : null}
			</div>
		</div>
	);
}

function RowMeta({ model, withProvider }: { model: WireModel; withProvider: boolean }) {
	const t = useT();
	const kind = kindLabel(t, model);
	const cost = costLabel(model);
	return (
		<span className="flex min-w-0 items-center gap-4 truncate text-text-muted tr-text-metadata">
			{withProvider ? <span className="shrink-0">{model.provider}</span> : null}
			{kind ? (
				<>
					{withProvider ? <span aria-hidden>·</span> : null}
					<KindGlyph model={model} />
					<span className="truncate">{kind}</span>
				</>
			) : null}
			{cost ? (
				<>
					{withProvider || kind ? <span aria-hidden>·</span> : null}
					<span className="shrink-0">{t("chat.modelPicker.costPerMillion", { cost })}</span>
				</>
			) : null}
			{withProvider || kind || cost ? <span aria-hidden>·</span> : null}
			<span className="shrink-0">{formatContext(model.contextWindow)}</span>
		</span>
	);
}

export const ModelEffortPicker = forwardRef<ModelEffortPickerHandle, ModelEffortPickerProps>(
	function ModelEffortPicker(
		{
			models,
			current,
			modelOnly,
			level = "off",
			onSelect,
			onSelectLevel,
			refreshing,
			onRefresh,
			preferences,
			defaultOption,
			container,
			className,
			canSetDefault = true,
			tabIndex,
			fitContainer = false,
			onTriggerKeyDown,
			variant = "pill",
			frame,
			testId = "model-selector",
			onOpenChange,
		},
		handleRef,
	) {
		const t = useT();
		const triggerRef = useRef<HTMLButtonElement>(null);
		const [list, setList] = useState<HTMLDivElement | null>(null);
		const [open, setOpen] = useState(false);
		const [query, setQuery] = useState("");
		const [showAll, setShowAll] = useState(false);
		const [expansion, setExpansion] = useState<GroupExpansion>(() =>
			initialGroupExpansion(null, []),
		);
		const listedCurrent =
			current && !defaultOption?.active
				? (models.find((model) => sameModel(model, current)) ?? null)
				: null;
		const shortlist = preferences.favorites.length > 0 || preferences.recents.length > 0;
		const currentOutsideShortlist =
			shortlist &&
			listedCurrent !== null &&
			!preferences.favorites.some((model) => sameModel(model, listedCurrent)) &&
			!preferences.recents.some((model) => sameModel(model, listedCurrent));
		const recents =
			currentOutsideShortlist && listedCurrent
				? [listedCurrent, ...preferences.recents]
				: preferences.recents;
		const currentSection = listedCurrent
			? preferences.favorites.some((model) => sameModel(model, listedCurrent))
				? "fav"
				: recents.some((model) => sameModel(model, listedCurrent))
					? "recent"
					: "all"
			: null;
		const source = modelOnly?.sources.find((option) => option.active);
		const initialRow = source
			? `source:${source.id}`
			: defaultOption?.active
				? DEFAULT_PAIR_ROW
				: listedCurrent && currentSection
					? rowValue(currentSection, listedCurrent)
					: "";
		useEffect(() => {
			if (!list) return;
			const observer = new ResizeObserver(() => {
				const item = list.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]');
				if (!item) return;
				const viewport = list.getBoundingClientRect();
				if (viewport.height === 0) return;
				const bounds = item.getBoundingClientRect();
				if (bounds.top < viewport.top) list.scrollTop -= viewport.top - bounds.top;
				else if (bounds.bottom > viewport.bottom) list.scrollTop += bounds.bottom - viewport.bottom;
			});
			observer.observe(list);
			return () => observer.disconnect();
		}, [list]);

		const openWith = (next: string) => {
			setQuery(next);
			setExpansion(initialGroupExpansion(current, preferences.favorites));
			setOpen(true);
			onOpenChange?.(true);
			onRefresh(false);
		};

		useImperativeHandle(handleRef, () => ({
			open: (q = "") => openWith(q),
			focus: () => triggerRef.current?.focus(),
		}));

		const close = () => {
			setOpen(false);
			onOpenChange?.(false);
			setQuery("");
			setShowAll(false);
		};

		const folded = shortlist && !showAll && query.trim() === "";
		const providers = useMemo(
			() => (open && folded ? groupByProvider(t, models).map((g) => g.provider) : []),
			[open, folded, t, models],
		);
		const searching = query !== "";
		const groups =
			open && !folded
				? pickerGroups(t, models, {
						pinned: preferences.favorites,
						query,
						expansion,
						row: groupRow,
					})
				: [];
		const emptyState = pickerEmptyState(query, models.length);

		const pickModel = (model: WireModel) => {
			const typedLevel = !modelOnly && trailingLevel(query, model);
			if (typedLevel) {
				onSelect({ model, level: typedLevel });
				close();
				return;
			}
			if (sameModel(model, current) && !defaultOption?.active) {
				close();
				return;
			}
			onSelect({ model });
			if (modelOnly) close();
			else setQuery("");
		};

		const renderModel = (model: WireModel, section: string) => {
			const favorite = preferences.isFavorite(model);
			const isCurrent = !defaultOption?.active && sameModel(model, current);
			const grouped = section === "all";
			return (
				<CommandItem
					key={rowValue(section, model)}
					value={rowValue(section, model)}
					keywords={rowKeywords(model)}
					data-testid="model-option"
					data-model-id={model.id}
					data-provider={model.provider}
					title={modelDescription(t, model)}
					onSelect={() => pickModel(model)}
					className={cn(
						"group/row min-h-panel-two-line-row gap-8",
						grouped && GROUPED_ROW,
						isCurrent && "bg-primary-subtle data-[selected=true]:bg-primary-subtle",
					)}
				>
					<span className="flex min-w-0 flex-1 items-start gap-8">
						{grouped ? null : (
							<ProviderGlyph provider={model.provider} className="mt-2 text-text-muted" />
						)}
						<span className="flex min-w-0 flex-1 flex-col">
							<span data-testid="model-option-name" className="truncate">
								{model.name}
							</span>
							<RowMeta model={model} withProvider={!grouped} />
						</span>
						{isCurrent ? <Check className="mt-2 size-14 shrink-0 text-primary" /> : null}
						<CopyButton
							getText={() => model.id}
							label={t("chat.modelPicker.copyModelId", { id: model.id })}
							onMouseDown={(event) => event.preventDefault()}
							onClick={(event) => event.stopPropagation()}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") event.stopPropagation();
							}}
							className="mt-2 group-hover/row:opacity-100 group-data-[selected=true]/row:opacity-100 pointer-coarse:hidden pointer-coarse:group-data-[selected=true]/row:inline-flex"
						/>
						{preferences.supported ? (
							<IconButton
								icon={favorite ? StarFill : StarLine}
								size="s"
								data-testid="model-favorite-toggle"
								data-hint-reveal
								data-favorite={favorite}
								label={
									favorite
										? t("chat.modelPicker.unpin", { model: model.name })
										: t("chat.modelPicker.pin", { model: model.name })
								}
								aria-pressed={favorite}
								selected={favorite}
								tone={favorite ? "warning" : undefined}
								onClick={(event) => {
									event.stopPropagation();
									preferences.toggleFavorite(model);
								}}
								className={cn(
									"mt-2 shrink-0",
									!favorite &&
										"opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 group-data-[selected=true]/row:opacity-100",
								)}
							/>
						) : null}
					</span>
				</CommandItem>
			);
		};

		const renderGroupHeader = (group: PickerGroup) => (
			<CommandItem
				value={groupRowValue(group.provider)}
				data-testid="model-group-toggle"
				data-provider={group.provider}
				aria-expanded={group.expanded}
				onSelect={() => setExpansion((prev) => toggleGroup(prev, group.provider, searching))}
				className="gap-8"
			>
				<ProviderGlyph provider={group.provider} className="text-text-muted" />
				<span className="min-w-0 flex-1 truncate tr-text-emphasis">{group.provider}</span>
				{group.auth ? (
					<span className="min-w-0 truncate text-text-subtle tr-text-metadata">{group.auth}</span>
				) : null}
				<span className="shrink-0 text-text-muted tr-text-metadata">{group.count}</span>
				{group.expanded ? (
					<ChevronDown className="size-14 shrink-0 text-text-muted" />
				) : (
					<ChevronRight className="size-14 shrink-0 text-text-muted" />
				)}
			</CommandItem>
		);

		const effortLevels = modelOnly ? [] : (current?.thinkingLevels ?? []);
		const isDefaultPair = current !== null && preferences.isDefault(current, level);
		const resetLevel =
			preferences.defaultEffort !== undefined &&
			preferences.defaultEffort !== level &&
			effortLevels.includes(preferences.defaultEffort)
				? preferences.defaultEffort
				: null;
		const following = defaultOption?.active ? defaultOption.resolved : null;
		const pillModel = defaultOption?.active ? (following?.model ?? null) : current;
		const pillLevel = following?.thinkingLevel ?? level;

		const iconSize =
			variant === "bubble" && frame !== undefined && frame > 24 ? "size-16" : "size-14";
		const pillIcon = defaultOption?.active ? (
			<Sparkles className={cn(iconSize, "shrink-0 text-text-muted")} />
		) : pillModel ? (
			<ProviderGlyph provider={pillModel.provider} className={cn(iconSize, "text-text-muted")} />
		) : null;
		const searchLabel = t(
			modelOnly ? "chat.modelPicker.search" : "chat.modelPicker.searchWithLevel",
		);
		const pillName = modelOnly
			? modelOnly.label
			: defaultOption?.active
				? t("common.default")
				: (pillModel?.name ?? t("chat.modelPicker.selectModel"));
		const bubble = variant === "bubble";
		const bubbleLabel = pillModel
			? t("chat.modelPicker.bubbleLabel", {
					model: pillModel.name,
					level: t(LEVEL_LABEL[pillLevel]),
				})
			: pillName;
		const trigger = (
			<PopoverTrigger
				ref={triggerRef}
				data-testid={testId}
				data-open={open}
				data-variant={variant}
				aria-label={bubble ? bubbleLabel : undefined}
				tabIndex={tabIndex}
				onKeyDown={(event) => {
					if (!isImeComposing(event.nativeEvent)) onTriggerKeyDown?.(event);
				}}
				className={cn(bubble ? BUBBLE_TRIGGER : PILL_TRIGGER, className)}
			>
				{bubble && frame ? (
					<>
						{pillIcon ?? <Chip className={cn(iconSize, "shrink-0 text-text-muted")} />}
						<EffortFrame
							level={pillModel ? pillLevel : undefined}
							levels={pillModel?.thinkingLevels ?? []}
							size={frame}
						/>
					</>
				) : bubble ? (
					<EffortRing
						level={pillModel ? pillLevel : undefined}
						levels={pillModel?.thinkingLevels ?? []}
						className="size-full"
					>
						{pillIcon ?? <Chip className="size-14 shrink-0 text-text-muted" />}
					</EffortRing>
				) : (
					<>
						<ModelEffortPill
							icon={pillIcon}
							name={pillName}
							detail={defaultOption?.active ? pillModel?.name : undefined}
							level={pillModel && !modelOnly ? pillLevel : undefined}
							levels={pillModel?.thinkingLevels ?? []}
							levelTestId="thinking-selector"
						/>
						{pillModel && hasKindGlyph(pillModel) ? (
							<IconTooltip label={describeAuth(t, pillModel)} wrapTrigger>
								<KindGlyph model={pillModel} className="text-text-muted" />
							</IconTooltip>
						) : null}
						<ChevronDown className="size-14 shrink-0 text-text-muted" />
					</>
				)}
			</PopoverTrigger>
		);

		return (
			<Popover open={open} onOpenChange={(next) => (next ? openWith("") : close())}>
				{bubble ? (
					<IconTooltip label={bubbleLabel} wrapTrigger>
						{trigger}
					</IconTooltip>
				) : (
					trigger
				)}
				<PopoverContent
					align="start"
					container={container}
					{...(container ? { collisionBoundary: container } : {})}
					{...(fitContainer ? { collisionPadding: FIT_PADDING } : {})}
					className="flex w-416 flex-col p-0"
				>
					<Command
						label={searchLabel}
						className="min-h-[calc(var(--space-32)+1px+var(--space-8)+var(--menu-row-height)+var(--panel-two-line-row-height))] flex-1 bg-transparent"
						filter={pickerFilter(groups, groupRow)}
						defaultValue={query === "" ? initialRow : ""}
					>
						<CommandInput placeholder={searchLabel} value={query} onValueChange={setQuery} />
						<CommandList ref={setList} className="max-h-320 min-h-0 flex-1">
							{emptyState === "no-match" ? (
								<CommandEmpty>{t("chat.modelPicker.noMatch")}</CommandEmpty>
							) : null}
							{emptyState === "no-models" ? (
								<p className="px-8 py-12 text-center text-text-muted tr-text-ui">
									{t(NO_MODELS_HINT)}
								</p>
							) : null}
							{modelOnly && !searching ? (
								<CommandGroup>
									{modelOnly.sources.map((option) => (
										<CommandItem
											key={option.id}
											value={`source:${option.id}`}
											data-testid={`model-source-${option.id}`}
											onSelect={() => {
												option.onSelect();
												close();
											}}
										>
											{option.label}
											{option.active ? (
												<Check className="ml-auto size-14 shrink-0 text-primary" />
											) : null}
										</CommandItem>
									))}
								</CommandGroup>
							) : null}
							{defaultOption ? (
								<CommandGroup>
									<CommandItem
										value={DEFAULT_PAIR_ROW}
										keywords={["default"]}
										data-testid="model-option-default"
										onSelect={() => {
											defaultOption.onSelect();
											close();
										}}
										className={cn(
											"min-h-panel-two-line-row gap-8",
											defaultOption.active &&
												"bg-primary-subtle data-[selected=true]:bg-primary-subtle",
										)}
									>
										<span className="flex min-w-0 flex-1 items-start gap-8">
											<Sparkles className="mt-2 size-16 shrink-0 text-text-muted" />
											<span className="flex min-w-0 flex-1 flex-col">
												<span>{t("common.default")}</span>
												<span className="truncate text-text-muted tr-text-metadata">
													{defaultOption.resolved?.model
														? t("chat.modelPicker.followsDefaultPair", {
																model: defaultOption.resolved.model.name,
																level: defaultOption.resolved.thinkingLevel,
															})
														: t("chat.modelPicker.followsDefault")}
												</span>
											</span>
											{defaultOption.active ? (
												<Check className="mt-2 size-14 shrink-0 text-primary" />
											) : null}
										</span>
									</CommandItem>
								</CommandGroup>
							) : null}
							{preferences.favorites.length > 0 ? (
								<CommandGroup heading={t("chat.modelPicker.pinned")}>
									{preferences.favorites.map((m) => renderModel(m, "fav"))}
								</CommandGroup>
							) : null}
							{recents.length > 0 ? (
								<CommandGroup heading={t("chat.modelPicker.recent")}>
									{recents.map((m) => renderModel(m, "recent"))}
								</CommandGroup>
							) : null}
							{folded ? (
								<CommandGroup>
									<CommandItem
										value="all:models"
										data-testid="model-show-all"
										onSelect={() => setShowAll(true)}
										className="min-h-panel-two-line-row gap-8 text-text-muted"
									>
										<span className="flex min-w-0 flex-1 items-start gap-8">
											<ChevronRight className="mt-2 size-16 shrink-0" />
											<span className="flex min-w-0 flex-1 flex-col">
												<span>{t("chat.modelPicker.allModels")}</span>
												<span className="truncate tr-text-metadata">
													{providers.join(" · ")} · {models.length}
												</span>
											</span>
										</span>
									</CommandItem>
								</CommandGroup>
							) : (
								groups.map((group) => (
									<CommandGroup key={group.provider} className={PROVIDER_GROUP}>
										{renderGroupHeader(group)}
										{group.expanded ? group.models.map((m) => renderModel(m, "all")) : null}
									</CommandGroup>
								))
							)}
						</CommandList>
					</Command>
					{onSelectLevel && current && effortLevels.length > 0 ? (
						<EffortSlider
							model={current}
							level={level}
							defaultLevel={preferences.defaultEffort}
							onSelectLevel={onSelectLevel}
						/>
					) : null}
					<div className="flex shrink-0 flex-wrap items-center gap-x-8 gap-y-4 border-border-default border-t px-8 py-4">
						{!modelOnly && canSetDefault && preferences.supported && current ? (
							<Button
								variant="ghost"
								size="s"
								iconLeft={isDefaultPair ? Check : Pin}
								data-testid="model-set-default"
								data-default={isDefaultPair}
								disabled={isDefaultPair}
								onClick={() => preferences.setDefault(current, level)}
							>
								{isDefaultPair ? t("chat.modelPicker.isDefault") : t("chat.modelPicker.setDefault")}
							</Button>
						) : null}
						{onSelectLevel && resetLevel ? (
							<Button
								variant="ghost"
								size="s"
								iconLeft={RefreshCw}
								data-testid="thinking-reset"
								onClick={() => onSelectLevel(resetLevel)}
							>
								{t("chat.modelPicker.resetTo", { level: resetLevel })}
							</Button>
						) : null}
						<Button
							variant="outline"
							size="m"
							iconLeft={RefreshCw}
							loading={refreshing}
							spinIcon
							data-testid="model-refresh"
							data-refreshing={refreshing}
							disabled={refreshing}
							onClick={() => onRefresh(true)}
							className="ml-auto"
						>
							{refreshing ? t("chat.modelPicker.updating") : t("chat.modelPicker.refresh")}
						</Button>
					</div>
				</PopoverContent>
			</Popover>
		);
	},
);
