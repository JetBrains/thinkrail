import {
	type ComposerGrowthLimit,
	DEFAULT_CONFIG,
	QUESTION_PANEL_HEIGHT_PERCENT,
	QUESTION_PANEL_PROTOCOL_VERSION,
	REPEAT_HINT_PROTOCOL_VERSION,
	STEP_DETAILS_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { type ChatMessageOrder, DEFAULT_CHAT_MESSAGE_ORDER } from "@/chat/chatPreferences";
import {
	SettingsChoice,
	type SettingsChoiceOption,
	SettingsGroup,
	SettingsNumberField,
	SettingsPage,
	type SettingsReset,
	SettingsRow,
} from "@/settingsKit";
import { CLIENT_PREFERENCE_DEFAULTS, type ResourcesCardEdge, useAppStore } from "@/store";
import { saveSettings } from "./saveSettings";
import {
	isClientPreferenceDefault,
	isConfigDefault,
	useClientPreferenceReset,
	useConfigReset,
} from "./settingDefaults";
import { SETTING, settingProps } from "./settingsCatalog";

type OptionSpec<T extends string> = SettingsChoiceOption<T> & { label: MessageKey };

const MESSAGE_ORDER_OPTIONS: OptionSpec<ChatMessageOrder>[] = [
	{
		id: "oldest-first",
		label: "settings.chat.order.oldestFirst",
		testId: "chat-order-oldest-first",
	},
	{
		id: "newest-first",
		label: "settings.chat.order.newestFirst",
		testId: "chat-order-newest-first",
	},
];

const CARD_EDGE_OPTIONS: OptionSpec<ResourcesCardEdge>[] = [
	{
		id: "header",
		label: "settings.chat.resourcesCardEdge.header",
		testId: "resources-card-edge-header",
	},
	{
		id: "bottom",
		label: "settings.chat.resourcesCardEdge.bottom",
		testId: "resources-card-edge-bottom",
	},
];

const GROWTH_OPTIONS: OptionSpec<ComposerGrowthLimit>[] = [
	{ id: "compact", label: "settings.chat.growth.compact", testId: "composer-growth-compact" },
	{ id: "roomy", label: "settings.chat.growth.roomy", testId: "composer-growth-roomy" },
	{ id: "half-chat", label: "settings.chat.growth.halfChat", testId: "composer-growth-half-chat" },
];

export function QuestionPanelHeightControl({
	protocolVersion,
	value,
	onCommit,
}: {
	protocolVersion: number | null;
	value: number;
	onCommit: (height: number) => Promise<boolean>;
}) {
	const t = useT();
	if (protocolVersion === null || protocolVersion < QUESTION_PANEL_PROTOCOL_VERSION) return null;
	return (
		<SettingsRow
			{...settingProps(t, SETTING.questionPanelHeight)}
			control={
				<SettingsNumberField
					label={t("settings.chat.questionPanelHeightInput")}
					value={value}
					min={QUESTION_PANEL_HEIGHT_PERCENT.min}
					max={QUESTION_PANEL_HEIGHT_PERCENT.max}
					unit={t("settings.chat.questionPanelHeightUnit")}
					testId="question-panel-height-input"
					onCommit={onCommit}
				/>
			}
			reset={{
				changed: !isConfigDefault("questionPanelHeight", value),
				onReset: () => void onCommit(DEFAULT_CONFIG.questionPanelHeight),
			}}
		/>
	);
}

export interface ChatPageProps {
	messageOrder: ChatMessageOrder;
	cardEdge: ResourcesCardEdge;
	growthLimit: ComposerGrowthLimit;
	panelHeight: number;
	protocolVersion: number | null;
	onMessageOrder: (order: ChatMessageOrder) => void;
	onCardEdge: (edge: ResourcesCardEdge) => void;
	onGrowthLimit: (limit: ComposerGrowthLimit) => void;
	onPanelHeight: (height: number) => Promise<boolean>;
	collapse?: SwitchControl | undefined;
	repeatHints?: RepeatHintsControl | undefined;
	showStepDetails?: ShowStepDetailsControl | undefined;
}

export interface SwitchControl {
	enabled: boolean;
	onChange: (enabled: boolean) => void;
	reset: SettingsReset;
}

export interface RepeatHintsControl {
	enabled: boolean;
	onChange: (enabled: boolean) => void;
	reset: SettingsReset;
}

export interface ShowStepDetailsControl {
	enabled: boolean;
	onChange: (enabled: boolean) => void;
	reset: SettingsReset;
}

export function ChatPage({
	messageOrder,
	cardEdge,
	growthLimit,
	panelHeight,
	protocolVersion,
	onMessageOrder,
	onCardEdge,
	onGrowthLimit,
	onPanelHeight,
	collapse,
	repeatHints,
	showStepDetails,
}: ChatPageProps) {
	const t = useT();
	return (
		<SettingsPage
			title={t("settings.nav.chat")}
			description={t("settings.chat.description")}
			testId="settings-chat"
		>
			<SettingsGroup title={t("settings.chat.messagesGroup")}>
				<SettingsRow
					{...settingProps(t, SETTING.messageOrder)}
					control={
						<SettingsChoice
							label={t("settings.chat.messageOrder")}
							options={MESSAGE_ORDER_OPTIONS.map((option) => ({
								...option,
								label: t(option.label),
							}))}
							value={messageOrder}
							cost="cheap"
							onSelect={onMessageOrder}
							testId="chat-message-order-control"
						/>
					}
					reset={{
						changed: !isClientPreferenceDefault("chatMessageOrder", messageOrder),
						onReset: () => onMessageOrder(DEFAULT_CHAT_MESSAGE_ORDER),
					}}
				/>
				{collapse ? (
					<SettingsRow
						{...settingProps(t, SETTING.composerCollapse)}
						testId="composer-collapse-row"
						control={
							<Switch
								checked={collapse.enabled}
								label={t("settings.chat.composerCollapse")}
								testId="composer-collapse-toggle"
								tabIndex={0}
								onCheckedChange={collapse.onChange}
							/>
						}
						reset={collapse.reset}
					/>
				) : null}
				<SettingsRow
					{...settingProps(t, SETTING.resourcesCardEdge)}
					control={
						<SettingsChoice
							label={t("settings.chat.resourcesCardEdge")}
							options={CARD_EDGE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
							value={cardEdge}
							cost="cheap"
							onSelect={onCardEdge}
							testId="resources-card-edge-control"
						/>
					}
					reset={{
						changed: !isClientPreferenceDefault("resourcesCardEdge", cardEdge),
						onReset: () => onCardEdge(CLIENT_PREFERENCE_DEFAULTS.resourcesCardEdge),
					}}
				/>
				<SettingsRow
					{...settingProps(t, SETTING.composerSize)}
					control={
						<SettingsChoice
							label={t("settings.chat.composerSize")}
							options={GROWTH_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
							value={growthLimit}
							cost="cheap"
							onSelect={onGrowthLimit}
							testId="composer-growth-control"
						/>
					}
					reset={{
						changed: !isConfigDefault("composerGrowthLimit", growthLimit),
						onReset: () => onGrowthLimit(DEFAULT_CONFIG.composerGrowthLimit),
					}}
				/>
				<QuestionPanelHeightControl
					protocolVersion={protocolVersion}
					value={panelHeight}
					onCommit={onPanelHeight}
				/>
				{repeatHints &&
				protocolVersion !== null &&
				protocolVersion >= REPEAT_HINT_PROTOCOL_VERSION ? (
					<SettingsRow
						{...settingProps(t, SETTING.repeatHints)}
						testId="repeat-hints-row"
						control={
							<Switch
								checked={repeatHints.enabled}
								label={t("settings.chat.repeatHints")}
								testId="repeat-hints-toggle"
								tabIndex={0}
								onCheckedChange={repeatHints.onChange}
							/>
						}
						reset={repeatHints.reset}
					/>
				) : null}
				{showStepDetails &&
				protocolVersion !== null &&
				protocolVersion >= STEP_DETAILS_PROTOCOL_VERSION ? (
					<SettingsRow
						{...settingProps(t, SETTING.showStepDetails)}
						testId="show-step-details-row"
						control={
							<Switch
								checked={showStepDetails.enabled}
								label={t("settings.chat.showStepDetails")}
								testId="show-step-details-toggle"
								tabIndex={0}
								onCheckedChange={showStepDetails.onChange}
							/>
						}
						reset={showStepDetails.reset}
					/>
				) : null}
			</SettingsGroup>
		</SettingsPage>
	);
}

export function ChatSettings() {
	const t = useT();
	const messageOrder = useAppStore((state) => state.chatMessageOrder);
	const growthLimit = useAppStore((state) => state.composerGrowthLimit);
	const panelHeight = useAppStore((state) => state.questionPanelHeight);
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const setChatMessageOrder = useAppStore((state) => state.setChatMessageOrder);
	const cardEdge = useAppStore((state) => state.resourcesCardEdge);
	const setResourcesCardEdge = useAppStore((state) => state.setResourcesCardEdge);
	const repeatHints = useAppStore((state) => state.repeatHints);
	const composerCollapse = useAppStore((state) => state.composerCollapse);
	const setComposerCollapse = useAppStore((state) => state.setComposerCollapse);
	const collapseReset = useClientPreferenceReset("composerCollapse");
	const repeatHintsReset = useConfigReset("repeatHints", "settings.chat.repeatHintsFailed");
	const showStepDetails = useAppStore((state) => state.showStepDetails);
	const showStepDetailsReset = useConfigReset(
		"showStepDetails",
		"settings.chat.showStepDetailsFailed",
	);

	return (
		<ChatPage
			messageOrder={messageOrder}
			cardEdge={cardEdge}
			growthLimit={growthLimit}
			panelHeight={panelHeight}
			protocolVersion={protocolVersion}
			onMessageOrder={(order) => {
				if (order !== messageOrder) setChatMessageOrder(order);
			}}
			onCardEdge={setResourcesCardEdge}
			onGrowthLimit={(composerGrowthLimit) => {
				if (composerGrowthLimit === growthLimit) return;
				void saveSettings({ composerGrowthLimit }, t("settings.chat.growthFailed"));
			}}
			onPanelHeight={(questionPanelHeight) =>
				saveSettings({ questionPanelHeight }, t("settings.chat.questionPanelHeightFailed"))
			}
			collapse={{
				enabled: composerCollapse,
				onChange: setComposerCollapse,
				reset: collapseReset,
			}}
			repeatHints={{
				enabled: repeatHints,
				onChange: (enabled) =>
					void saveSettings({ repeatHints: enabled }, t("settings.chat.repeatHintsFailed")),
				reset: repeatHintsReset,
			}}
			showStepDetails={{
				enabled: showStepDetails,
				onChange: (enabled) =>
					void saveSettings({ showStepDetails: enabled }, t("settings.chat.showStepDetailsFailed")),
				reset: showStepDetailsReset,
			}}
		/>
	);
}
