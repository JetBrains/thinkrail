import {
	RiAddLine,
	RiAlertLine,
	RiDeleteBin6Line,
	RiDeviceLine,
	RiEditLine,
	RiTeamLine,
} from "@remixicon/react";
import type {
	AccessInviteSummary,
	AccessPerson,
	GatewayApiParams,
	GatewayApiRoute,
	GatewayContainerEngine,
	GatewayHost,
	GatewayHostAction,
	GatewayHostError,
	GatewayProvider,
	GatewayProviderDraft,
	GatewayProviderKind,
	GatewaySpawnerKind,
	GatewaySpawnerSetting,
	GatewayState,
	PendingJoin,
} from "@thinkrail/contracts";
import {
	GATEWAY_CONTAINER_ENGINES,
	GATEWAY_PROVIDER_KINDS,
	GATEWAY_SPAWNER_KINDS,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { inputClass } from "@thinkrail/ui/input";
import { Switch } from "@thinkrail/ui/switch";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { DEFAULT_INVITE_MINUTES, InviteExpiry } from "@/access";
import { PersonDevices } from "./PersonDevices";
import { ConfirmAction, CopyLink, formatTime, ROW, Tag } from "./parts";

const CELL = "px-8 py-4 text-left tr-text-ui text-text-default";
const HEAD = "px-8 py-4 text-left tr-text-metadata text-text-muted";

const DEFAULT_BASE_URLS: { readonly [K in GatewayProviderKind]: string } = {
	anthropic: "https://api.anthropic.com",
	"openai-compatible": "https://api.openai.com/v1",
};

const KIND_LABEL: { readonly [K in GatewayProviderKind]: MessageKey } = {
	anthropic: "gateway.providers.kind.anthropic",
	"openai-compatible": "gateway.providers.kind.openaiCompatible",
};

const HOST_STATUS: Record<NonNullable<GatewayHost["status"]> | "unknown", MessageKey> = {
	running: "gateway.host.running",
	stopped: "gateway.host.stopped",
	missing: "gateway.host.missing",
	unknown: "gateway.host.unknown",
};

const HOST_ERROR: { readonly [E in GatewayHostError]: MessageKey } = {
	SPAWNER_UNSUPPORTED: "gateway.hostError.unsupported",
	SPAWNER_INVALID_SPEC: "gateway.hostError.invalidSpec",
	SPAWNER_COMMAND_FAILED: "gateway.hostError.commandFailed",
	SPAWNER_START_TIMEOUT: "gateway.hostError.startTimeout",
	SPAWNER_HOME_OPEN: "gateway.hostError.homeOpen",
	GATEWAY_HOST_UNREACHABLE: "gateway.hostError.unreachable",
};

const SPAWNER_LABEL: { readonly [K in GatewaySpawnerKind]: MessageKey } = {
	"os-user": "gateway.spawner.osUser",
	container: "gateway.spawner.container",
};

const ENGINE_LABEL: { readonly [E in GatewayContainerEngine]: MessageKey } = {
	docker: "gateway.spawner.docker",
	podman: "gateway.spawner.podman",
};

/** The admin actions that answer with the new state; an invite also answers its link. */
export type GatewayActionRoute = Exclude<GatewayApiRoute, "invite">;

export type GatewayAct = <R extends GatewayActionRoute>(
	route: R,
	params: GatewayApiParams[R],
) => void;

export interface CreatedInvite {
	readonly inviteId: string;
	readonly link: string;
	/** The person it adds a device to; absent, it invites a new one. */
	readonly forPersonId?: string;
}

export interface GatewayAdminViewProps {
	readonly state: GatewayState;
	/** The invite link just created, shown until it is used or no longer works. */
	readonly inviteLink: CreatedInvite | null;
	readonly error: MessageKey | null;
	readonly act: GatewayAct;
	readonly invite: (params: GatewayApiParams["invite"]) => void;
	/** Leaves for the admin's own host origin. */
	readonly openWorkspace: () => void;
}

const modelsText = (models: readonly string[]): string => models.join(", ");

export const parseModels = (text: string): string[] =>
	text
		.split(/[\s,]+/)
		.map((model) => model.trim())
		.filter(Boolean);

function formatNumber(t: Translator, value: number): string {
	return new Intl.NumberFormat(localeOf(t)).format(value);
}

function Section({
	testId,
	title,
	description,
	action,
	children,
}: {
	testId: string;
	title: string;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			data-testid={testId}
			className="flex flex-col gap-12 rounded-lg border border-border-muted bg-container-elevated-bg p-16"
		>
			<header className="flex items-start justify-between gap-12">
				<div className="flex flex-col gap-4">
					<h2 className="tr-title-section text-text-default">{title}</h2>
					{description ? <p className="tr-text-ui text-text-muted">{description}</p> : null}
				</div>
				{action}
			</header>
			{children}
		</section>
	);
}

function hostErrorText(
	t: Translator,
	error: GatewayHostError,
	setting: GatewaySpawnerSetting | undefined,
): string {
	return error === "SPAWNER_UNSUPPORTED" && setting?.kind === "container"
		? t("gateway.hostError.unsupportedContainer", { engine: t(ENGINE_LABEL[setting.engine]) })
		: t(HOST_ERROR[error]);
}

function hostLabel(
	t: Translator,
	host: GatewayHost | undefined,
	setting: GatewaySpawnerSetting | undefined,
): string {
	const reported = t(HOST_STATUS[host?.status ?? "unknown"]);
	const ended = host?.status === "stopped" || host?.status === "missing";
	const status = !host?.held
		? reported
		: ended
			? t("gateway.host.held")
			: t("gateway.host.heldOnly", { status: reported });
	return host?.error
		? t("gateway.host.withError", {
				status,
				error: hostErrorText(t, host.error, host.outdated ?? setting),
			})
		: status;
}

function PersonRow({
	person,
	host,
	revoked,
	setting,
	deviceLink,
	act,
	invite,
	onRemove,
}: {
	person: AccessPerson;
	host: GatewayHost | undefined;
	revoked: boolean;
	/** The setting new hosts start under, when the admin can switch it. */
	setting: GatewaySpawnerSetting | undefined;
	deviceLink: string | null;
	act: GatewayAct;
	invite: GatewayAdminViewProps["invite"];
	onRemove: (person: AccessPerson) => void;
}) {
	const t = useT();
	const running = host?.status === "running";
	const hostAction = (action: GatewayHostAction) => () =>
		act("host", { personId: person.id, action });
	return (
		<li data-testid="gateway-person" data-person-id={person.id} className={ROW}>
			<div className="flex min-w-0 flex-col gap-4">
				<span className="flex items-center gap-8">
					<span className="tr-title-compact text-text-default">{person.name}</span>
					{person.role === "owner" ? <Tag>{t("gateway.people.admin")}</Tag> : null}
					{revoked ? <Tag>{t("gateway.models.revoked")}</Tag> : null}
					{running && host.outdated ? <Tag>{t("gateway.spawner.restartToSwitch")}</Tag> : null}
				</span>
				<span data-testid="gateway-host-status" className="tr-text-metadata text-text-muted">
					{hostLabel(t, host, setting)}
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-4">
				{running ? (
					<>
						<Button variant="outline" size="m" onClick={hostAction("restart")}>
							{t("gateway.host.restart")}
						</Button>
						<Button variant="outline" size="m" onClick={hostAction("stop")}>
							{t("gateway.host.stop")}
						</Button>
					</>
				) : (
					<Button
						variant="outline"
						size="m"
						data-testid="gateway-host-start"
						onClick={hostAction("start")}
					>
						{t("gateway.host.start")}
					</Button>
				)}
				<Button
					variant="ghost"
					size="m"
					iconLeft={RiDeviceLine}
					data-testid="gateway-device-add"
					onClick={() => invite({ forPersonId: person.id, ttlMinutes: DEFAULT_INVITE_MINUTES })}
				>
					{t("gateway.devices.add")}
				</Button>
				<Button
					variant="ghost"
					size="m"
					data-testid="gateway-model-access"
					onClick={() => act("model-access", { personId: person.id, enabled: revoked })}
				>
					{t(revoked ? "gateway.models.restore" : "gateway.models.revoke")}
				</Button>
				{person.owner ? null : (
					<Button
						variant="ghost"
						tone="danger"
						size="m"
						iconLeft={RiDeleteBin6Line}
						data-testid="gateway-person-remove"
						onClick={() => onRemove(person)}
					>
						{t("gateway.people.remove")}
					</Button>
				)}
			</div>
			<PersonDevices person={person} link={deviceLink} act={act} />
		</li>
	);
}

function PeopleSection({
	state,
	inviteLink,
	act,
	invite,
}: Pick<GatewayAdminViewProps, "state" | "inviteLink" | "act" | "invite">) {
	const t = useT();
	const [removing, setRemoving] = useState<AccessPerson | null>(null);
	const revoked = new Set(state.revoked);
	return (
		<Section testId="gateway-people" title={t("gateway.people.title")}>
			<ul className="flex flex-col">
				{state.access.people.map((person) => (
					<PersonRow
						key={person.id}
						person={person}
						host={state.hosts.find((host) => host.personId === person.id)}
						revoked={revoked.has(person.id)}
						setting={state.spawner}
						deviceLink={inviteLink?.forPersonId === person.id ? inviteLink.link : null}
						act={act}
						invite={invite}
						onRemove={setRemoving}
					/>
				))}
			</ul>
			{removing ? (
				<ConfirmAction
					testId="gateway-remove"
					title={t("gateway.people.removeTitle", { name: removing.name })}
					description={t("gateway.people.removeDescription")}
					confirmLabel={t("gateway.people.remove")}
					onCancel={() => setRemoving(null)}
					onConfirm={() => {
						act("remove-person", { personId: removing.id });
						setRemoving(null);
					}}
				/>
			) : null}
		</Section>
	);
}

const makesAdmin = (join: PendingJoin) => join.role === "owner" && !join.forPersonId;

function JoinsSection({ pending, act }: { pending: readonly PendingJoin[]; act: GatewayAct }) {
	const t = useT();
	const [approvingId, setApprovingId] = useState<string | null>(null);
	const approving = pending.find((join) => join.id === approvingId && makesAdmin(join));
	if (pending.length === 0) return null;
	return (
		<Section
			testId="gateway-joins"
			title={t("gateway.joins.title")}
			description={t("gateway.joins.description")}
		>
			<ul className="flex flex-col">
				{pending.map((join) => (
					<li key={join.id} data-testid="gateway-join" className={ROW}>
						<div className="flex min-w-0 flex-col gap-4">
							<span className="flex items-center gap-8 tr-title-compact text-text-default">
								{join.personName}
								{makesAdmin(join) ? <Tag>{t("gateway.joins.willBeAdmin")}</Tag> : null}
							</span>
							<span className="tr-text-metadata text-text-muted">
								{join.forPersonId
									? t("gateway.joins.newDevice", { device: join.deviceName })
									: join.deviceName}
							</span>
						</div>
						<div className="flex items-center gap-8">
							{join.code ? (
								<span data-testid="gateway-join-code" className="tr-code-text text-text-default">
									{join.code}
								</span>
							) : null}
							<Button
								size="m"
								data-testid="gateway-join-approve"
								onClick={() =>
									makesAdmin(join) ? setApprovingId(join.id) : act("approve", { joinId: join.id })
								}
							>
								{t("gateway.joins.approve")}
							</Button>
							<Button variant="outline" size="m" onClick={() => act("deny", { joinId: join.id })}>
								{t("gateway.joins.deny")}
							</Button>
						</div>
					</li>
				))}
			</ul>
			{approving ? (
				<ConfirmAction
					testId="gateway-approve-admin"
					title={t("gateway.joins.adminTitle", { name: approving.personName })}
					description={t("gateway.people.adminPowers")}
					confirmLabel={t("gateway.joins.approveAdmin")}
					onCancel={() => setApprovingId(null)}
					onConfirm={() => {
						act("approve", { joinId: approving.id });
						setApprovingId(null);
					}}
				/>
			) : null}
		</Section>
	);
}

function InvitesSection({
	invites,
	people,
	inviteLink,
	act,
	invite,
}: {
	invites: readonly AccessInviteSummary[];
	people: readonly AccessPerson[];
	inviteLink: string | null;
	act: GatewayAct;
	invite: GatewayAdminViewProps["invite"];
}) {
	const t = useT();
	const [admin, setAdmin] = useState(false);
	const [ttlMinutes, setTtlMinutes] = useState(DEFAULT_INVITE_MINUTES);
	const [confirming, setConfirming] = useState(false);
	return (
		<Section
			testId="gateway-invites"
			title={t("gateway.invites.title")}
			description={t("gateway.invites.description")}
		>
			<InviteExpiry minutes={ttlMinutes} onChange={setTtlMinutes} />
			<div className="flex flex-wrap items-center gap-12">
				<Button
					size="l"
					iconLeft={RiAddLine}
					data-testid="gateway-invite-create"
					onClick={() => (admin ? setConfirming(true) : invite({ admin, ttlMinutes }))}
				>
					{t("gateway.invites.create")}
				</Button>
				<span className="flex items-center gap-8 tr-text-ui text-text-default">
					<Switch checked={admin} label={t("gateway.invites.admin")} onCheckedChange={setAdmin} />
					{t("gateway.invites.admin")}
				</span>
			</div>
			{confirming ? (
				<ConfirmAction
					testId="gateway-invite-admin"
					title={t("gateway.invites.adminTitle")}
					description={t("gateway.people.adminPowers")}
					confirmLabel={t("gateway.invites.adminConfirm")}
					onCancel={() => setConfirming(false)}
					onConfirm={() => {
						invite({ admin: true, ttlMinutes });
						setConfirming(false);
						setAdmin(false);
					}}
				/>
			) : null}
			{inviteLink ? <CopyLink link={inviteLink} /> : null}
			{invites.length > 0 ? (
				<ul className="flex flex-col">
					{invites.map((live) => (
						<li key={live.id} data-testid="gateway-invite" className={ROW}>
							<span className="flex items-center gap-8 tr-text-ui text-text-default">
								{t("gateway.invites.expires", { time: formatTime(t, live.expiresAt) })}
								{live.role === "owner" ? <Tag>{t("gateway.people.admin")}</Tag> : null}
								{live.forPersonId ? (
									<Tag>
										{t("gateway.invites.forDevice", {
											name: people.find((person) => person.id === live.forPersonId)?.name ?? "",
										})}
									</Tag>
								) : null}
							</span>
							<Button
								variant="ghost"
								size="m"
								onClick={() => act("cancel-invite", { inviteId: live.id })}
							>
								{t("common.cancel")}
							</Button>
						</li>
					))}
				</ul>
			) : null}
		</Section>
	);
}

/** A saved key goes only to the origin it was given for; anywhere else the provider needs its key again. */
export const sameOrigin = (saved: string, typed: string): boolean =>
	URL.canParse(typed) && URL.canParse(saved) && new URL(typed).origin === new URL(saved).origin;

type ProviderEdit = { readonly kind: "new" } | { readonly kind: "edit"; provider: GatewayProvider };

function ProviderForm({
	edit,
	onCancel,
	onSave,
}: {
	edit: ProviderEdit;
	onCancel: () => void;
	onSave: (draft: GatewayProviderDraft) => void;
}) {
	const t = useT();
	const ids = useId();
	const previous = edit.kind === "edit" ? edit.provider : null;
	const [name, setName] = useState(previous?.name ?? "");
	const [kind, setKind] = useState<GatewayProviderKind>(previous?.kind ?? "anthropic");
	const [baseUrl, setBaseUrl] = useState(previous?.baseUrl ?? DEFAULT_BASE_URLS.anthropic);
	const [apiKey, setApiKey] = useState("");
	const [models, setModels] = useState(modelsText(previous?.models ?? []));
	const chooseKind = (next: GatewayProviderKind) => {
		if (baseUrl === DEFAULT_BASE_URLS[kind]) setBaseUrl(DEFAULT_BASE_URLS[next]);
		setKind(next);
	};
	const keepsKey = previous !== null && sameOrigin(previous.baseUrl, baseUrl);
	const ready = name.trim() !== "" && baseUrl.trim() !== "" && (keepsKey || apiKey !== "");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!ready) return;
		onSave({
			...(previous ? { id: previous.id } : {}),
			name: name.trim(),
			kind,
			baseUrl: baseUrl.trim(),
			...(apiKey ? { apiKey } : {}),
			models: parseModels(models),
		});
	};
	return (
		<form
			data-testid="gateway-provider-form"
			className="flex flex-col gap-12 rounded-md border border-border-muted bg-container-content-bg p-12"
			onSubmit={submit}
		>
			<label htmlFor={`${ids}-name`} className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">
					{t("gateway.providers.field.name")}
				</span>
				<input
					id={`${ids}-name`}
					data-testid="gateway-provider-name"
					autoComplete="off"
					value={name}
					onChange={(event) => setName(event.target.value)}
					className={inputClass("l", "w-full min-w-0")}
				/>
			</label>
			<div className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">
					{t("gateway.providers.field.kind")}
				</span>
				<div className="flex gap-4">
					{GATEWAY_PROVIDER_KINDS.map((option) => (
						<ToggleSegment
							key={option}
							testid={`gateway-provider-kind-${option}`}
							label={t(KIND_LABEL[option])}
							active={kind === option}
							onClick={() => chooseKind(option)}
						/>
					))}
				</div>
			</div>
			<label htmlFor={`${ids}-url`} className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">
					{t("gateway.providers.field.baseUrl")}
				</span>
				<input
					id={`${ids}-url`}
					data-testid="gateway-provider-url"
					autoComplete="off"
					spellCheck={false}
					value={baseUrl}
					onChange={(event) => setBaseUrl(event.target.value)}
					className={inputClass("l", "w-full min-w-0")}
				/>
			</label>
			<label htmlFor={`${ids}-key`} className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">
					{t("gateway.providers.field.apiKey")}
				</span>
				<input
					id={`${ids}-key`}
					data-testid="gateway-provider-key"
					type="password"
					autoComplete="new-password"
					spellCheck={false}
					value={apiKey}
					placeholder={keepsKey ? t("gateway.providers.field.apiKeyKeep") : ""}
					onChange={(event) => setApiKey(event.target.value)}
					className={inputClass("l", "w-full min-w-0")}
				/>
			</label>
			<label htmlFor={`${ids}-models`} className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">
					{t("gateway.providers.field.models")}
				</span>
				<input
					id={`${ids}-models`}
					data-testid="gateway-provider-models"
					autoComplete="off"
					spellCheck={false}
					value={models}
					onChange={(event) => setModels(event.target.value)}
					className={inputClass("l", "w-full min-w-0")}
				/>
				<span className="tr-text-metadata text-text-muted">
					{t(
						kind === "anthropic"
							? "gateway.providers.field.modelsHintAnthropic"
							: "gateway.providers.field.modelsHint",
					)}
				</span>
			</label>
			<div className="flex justify-end gap-8">
				<Button variant="outline" size="l" onClick={onCancel}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" size="l" data-testid="gateway-provider-save" disabled={!ready}>
					{t("common.save")}
				</Button>
			</div>
		</form>
	);
}

/** Each backend keeps its own copy of a person's chats and files; the image and network do not decide where they live. */
export function sameBackend(a: GatewaySpawnerSetting, b: GatewaySpawnerSetting): boolean {
	return (
		a.kind === b.kind &&
		(a.kind !== "container" || (b.kind === "container" && a.engine === b.engine))
	);
}

function spawnerSummary(t: Translator, setting: GatewaySpawnerSetting): string {
	return setting.kind === "os-user"
		? t("gateway.spawner.current.osUser")
		: t("gateway.spawner.current.container", {
				engine: t(ENGINE_LABEL[setting.engine]),
				image: setting.image,
			});
}

/** Which backend new hosts start under: OS users, or containers of an engine, image and network. */
export function SpawnerSection({
	setting,
	act,
}: {
	setting: GatewaySpawnerSetting;
	act: GatewayAct;
}) {
	const t = useT();
	const ids = useId();
	const [kind, setKind] = useState<GatewaySpawnerKind>(setting.kind);
	const [engine, setEngine] = useState<GatewayContainerEngine>(
		setting.kind === "container" ? setting.engine : "docker",
	);
	const [image, setImage] = useState(setting.kind === "container" ? setting.image : "");
	const [network, setNetwork] = useState(
		setting.kind === "container" ? (setting.network ?? "") : "",
	);
	const chosen: GatewaySpawnerSetting | null =
		kind === "os-user"
			? { kind }
			: image.trim()
				? {
						kind,
						engine,
						image: image.trim(),
						...(network.trim() ? { network: network.trim() } : {}),
					}
				: null;
	const [confirming, setConfirming] = useState<GatewaySpawnerSetting | null>(null);
	const changed = chosen !== null && JSON.stringify(chosen) !== JSON.stringify(setting);
	const movesData = chosen !== null && !sameBackend(chosen, setting);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!chosen || !changed) return;
		if (movesData) setConfirming(chosen);
		else act("spawner", chosen);
	};
	return (
		<Section
			testId="gateway-spawner"
			title={t("gateway.spawner.title")}
			description={t("gateway.spawner.description")}
		>
			<p data-testid="gateway-spawner-current" className="tr-text-ui text-text-default">
				{spawnerSummary(t, setting)}
			</p>
			<form className="flex flex-col gap-12" onSubmit={submit}>
				<div className="flex gap-4">
					{GATEWAY_SPAWNER_KINDS.map((option) => (
						<ToggleSegment
							key={option}
							testid={`gateway-spawner-kind-${option}`}
							label={t(SPAWNER_LABEL[option])}
							active={kind === option}
							onClick={() => setKind(option)}
						/>
					))}
				</div>
				{kind === "container" ? (
					<>
						<div className="flex flex-col gap-4">
							<span className="tr-title-compact text-text-default">
								{t("gateway.spawner.engine")}
							</span>
							<div className="flex gap-4">
								{GATEWAY_CONTAINER_ENGINES.map((option) => (
									<ToggleSegment
										key={option}
										testid={`gateway-spawner-engine-${option}`}
										label={t(ENGINE_LABEL[option])}
										active={engine === option}
										onClick={() => setEngine(option)}
									/>
								))}
							</div>
						</div>
						<label htmlFor={`${ids}-image`} className="flex flex-col gap-4">
							<span className="tr-title-compact text-text-default">
								{t("gateway.spawner.image")}
							</span>
							<input
								id={`${ids}-image`}
								data-testid="gateway-spawner-image"
								autoComplete="off"
								spellCheck={false}
								value={image}
								onChange={(event) => setImage(event.target.value)}
								className={inputClass("l", "w-full min-w-0")}
							/>
							<span className="tr-text-metadata text-text-muted">
								{t("gateway.spawner.imageHint")}
							</span>
						</label>
						<label htmlFor={`${ids}-network`} className="flex flex-col gap-4">
							<span className="tr-title-compact text-text-default">
								{t("gateway.spawner.network")}
							</span>
							<input
								id={`${ids}-network`}
								data-testid="gateway-spawner-network"
								autoComplete="off"
								spellCheck={false}
								value={network}
								onChange={(event) => setNetwork(event.target.value)}
								className={inputClass("l", "w-full min-w-0")}
							/>
						</label>
					</>
				) : null}
				<div className="flex justify-end">
					<Button type="submit" size="l" data-testid="gateway-spawner-save" disabled={!changed}>
						{t("common.save")}
					</Button>
				</div>
			</form>
			{confirming ? (
				<ConfirmAction
					testId="gateway-spawner-switch"
					title={t("gateway.spawner.confirmTitle")}
					description={t("gateway.spawner.confirmDescription")}
					confirmLabel={t("gateway.spawner.confirmSwitch")}
					onCancel={() => setConfirming(null)}
					onConfirm={() => {
						act("spawner", confirming);
						setConfirming(null);
					}}
				/>
			) : null}
		</Section>
	);
}

function ProvidersSection({
	providers,
	act,
}: {
	providers: readonly GatewayProvider[];
	act: GatewayAct;
}) {
	const t = useT();
	const [edit, setEdit] = useState<ProviderEdit | null>(null);
	return (
		<Section
			testId="gateway-providers"
			title={t("gateway.providers.title")}
			description={t("gateway.providers.description")}
			action={
				edit ? null : (
					<Button
						variant="outline"
						size="m"
						iconLeft={RiAddLine}
						data-testid="gateway-provider-add"
						onClick={() => setEdit({ kind: "new" })}
					>
						{t("gateway.providers.add")}
					</Button>
				)
			}
		>
			{providers.length === 0 && !edit ? (
				<p className="tr-text-ui text-text-muted">{t("gateway.providers.empty")}</p>
			) : null}
			<ul className="flex flex-col">
				{providers.map((provider) => (
					<li
						key={provider.id}
						data-testid="gateway-provider"
						data-provider-id={provider.id}
						className={ROW}
					>
						<div className="flex min-w-0 flex-col gap-4">
							<span className="flex items-center gap-8">
								<span className="tr-title-compact text-text-default">{provider.name}</span>
								<Tag>{t(KIND_LABEL[provider.kind])}</Tag>
								<Tag>{t("gateway.providers.keySaved")}</Tag>
							</span>
							<span className="tr-code-text-small text-text-muted">{provider.baseUrl}</span>
							<span className="tr-text-metadata text-text-muted">
								{provider.models.length > 0
									? modelsText(provider.models)
									: t("gateway.providers.allModels")}
							</span>
						</div>
						<div className="flex items-center gap-4">
							<Button
								variant="ghost"
								size="m"
								iconLeft={RiEditLine}
								onClick={() => setEdit({ kind: "edit", provider })}
							>
								{t("common.edit")}
							</Button>
							<Button
								variant="ghost"
								tone="danger"
								size="m"
								iconLeft={RiDeleteBin6Line}
								onClick={() => act("remove-provider", { providerId: provider.id })}
							>
								{t("common.remove")}
							</Button>
						</div>
					</li>
				))}
			</ul>
			{edit ? (
				<ProviderForm
					key={edit.kind === "edit" ? edit.provider.id : "new"}
					edit={edit}
					onCancel={() => setEdit(null)}
					onSave={(draft) => {
						act("provider", draft);
						setEdit(null);
					}}
				/>
			) : null}
		</Section>
	);
}

function UsageSection({ state }: { state: GatewayState }) {
	const t = useT();
	const names = new Map(state.access.people.map((person) => [person.id, person.name]));
	const providers = new Map(state.providers.map((provider) => [provider.id, provider.name]));
	const rows = [...state.usage].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
	return (
		<Section testId="gateway-usage" title={t("gateway.usage.title")}>
			{rows.length === 0 ? (
				<p className="tr-text-ui text-text-muted">{t("gateway.usage.empty")}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full border-collapse">
						<thead>
							<tr className="border-border-muted border-b">
								<th className={HEAD}>{t("gateway.usage.person")}</th>
								<th className={HEAD}>{t("gateway.usage.provider")}</th>
								<th className={HEAD}>{t("gateway.usage.requests")}</th>
								<th className={HEAD}>{t("gateway.usage.input")}</th>
								<th className={HEAD}>{t("gateway.usage.output")}</th>
								<th className={HEAD}>{t("gateway.usage.cacheRead")}</th>
								<th className={HEAD}>{t("gateway.usage.lastUsed")}</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr
									key={`${row.personId}/${row.providerId}`}
									data-testid="gateway-usage-row"
									className="border-border-muted border-b last:border-b-0"
								>
									<td className={CELL}>
										{names.get(row.personId) ?? t("gateway.usage.removedPerson")}
									</td>
									<td className={CELL}>{providers.get(row.providerId) ?? row.providerId}</td>
									<td className={CELL}>{formatNumber(t, row.requests)}</td>
									<td className={CELL}>{formatNumber(t, row.inputTokens)}</td>
									<td className={CELL}>{formatNumber(t, row.outputTokens)}</td>
									<td className={CELL}>{formatNumber(t, row.cacheReadTokens)}</td>
									<td className={CELL}>{formatTime(t, row.lastUsedAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Section>
	);
}

/** The admin surface itself, props-driven: people, approvals, invites, hosts, shared providers and usage. */
export function GatewayAdminView({
	state,
	inviteLink,
	error,
	act,
	invite,
	openWorkspace,
}: GatewayAdminViewProps) {
	const t = useT();
	const live = state.access.invites.some((open) => open.id === inviteLink?.inviteId);
	const link = live ? inviteLink : null;
	return (
		<main
			data-testid="gateway-admin"
			className="flex min-h-dvh justify-center bg-container-workspace-bg p-16"
		>
			<div className="flex w-full max-w-[56rem] flex-col gap-16">
				<header className="flex flex-wrap items-center justify-between gap-12">
					<div className="flex items-center gap-12">
						<RiTeamLine className="size-24 text-primary" />
						<div className="flex flex-col gap-4">
							<h1 className="tr-title-dialog text-text-default">{t("gateway.title")}</h1>
							<p className="tr-text-ui text-text-muted">{t("gateway.description")}</p>
						</div>
					</div>
					<Button
						variant="soft-primary"
						size="l"
						data-testid="gateway-open-workspace"
						onClick={openWorkspace}
					>
						{t("gateway.openWorkspace")}
					</Button>
				</header>
				{error ? (
					<p
						role="alert"
						data-testid="gateway-error"
						className="flex items-start gap-8 text-feedback-error tr-text-ui"
					>
						<RiAlertLine className="mt-2 size-16 shrink-0" />
						<span className="min-w-0">{t(error)}</span>
					</p>
				) : null}
				<JoinsSection pending={state.access.pending} act={act} />
				<PeopleSection state={state} inviteLink={link} act={act} invite={invite} />
				<InvitesSection
					invites={state.access.invites}
					people={state.access.people}
					inviteLink={link && !link.forPersonId ? link.link : null}
					act={act}
					invite={invite}
				/>
				{state.spawner ? (
					<SpawnerSection key={JSON.stringify(state.spawner)} setting={state.spawner} act={act} />
				) : null}
				<ProvidersSection providers={state.providers} act={act} />
				<UsageSection state={state} />
			</div>
		</main>
	);
}
