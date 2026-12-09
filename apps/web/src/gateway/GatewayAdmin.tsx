import {
	RiAddLine,
	RiAlertLine,
	RiCheckLine,
	RiDeleteBin6Line,
	RiEditLine,
	RiFileCopyLine,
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
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { Switch } from "@thinkrail/ui/switch";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { copyText } from "@/lib";

const FIELD =
	"w-full min-w-0 rounded-sm border border-control-border-default bg-control-bg px-12 py-8 tr-text-ui text-text-default transition-colors placeholder:text-text-muted focus-visible:border-control-border-active focus-visible:focus-ring";
const ROW =
	"flex flex-wrap items-center justify-between gap-8 border-border-muted border-b py-8 last:border-b-0";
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

export interface GatewayAdminViewProps {
	readonly state: GatewayState;
	/** The invite link just created, shown once. */
	readonly inviteLink: string | null;
	readonly error: MessageKey | null;
	readonly act: GatewayAct;
	readonly invite: (admin: boolean) => void;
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

function formatTime(t: Translator, at: number): string {
	return new Intl.DateTimeFormat(localeOf(t), { dateStyle: "medium", timeStyle: "short" }).format(
		at,
	);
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

function Tag({ children }: { children: ReactNode }) {
	return (
		<span className="rounded-sm border border-border-muted px-4 tr-text-metadata text-text-muted">
			{children}
		</span>
	);
}

function hostLabel(t: Translator, host: GatewayHost | undefined): string {
	const status = t(HOST_STATUS[host?.status ?? "unknown"]);
	return host?.error
		? t("gateway.host.withError", { status, error: t(HOST_ERROR[host.error]) })
		: status;
}

function PersonRow({
	person,
	host,
	revoked,
	spawner,
	act,
	onRemove,
}: {
	person: AccessPerson;
	host: GatewayHost | undefined;
	revoked: boolean;
	/** The kind new hosts start under, when the admin can switch it. */
	spawner: GatewaySpawnerKind | undefined;
	act: GatewayAct;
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
					{host?.spawner && spawner && host.spawner !== spawner ? (
						<Tag>{t("gateway.spawner.restartToSwitch")}</Tag>
					) : null}
				</span>
				<span data-testid="gateway-host-status" className="tr-text-metadata text-text-muted">
					{hostLabel(t, host)}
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
		</li>
	);
}

function RemoveDialog({
	person,
	onCancel,
	onConfirm,
}: {
	person: AccessPerson;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const t = useT();
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<DialogContent data-testid="gateway-remove-dialog" className="max-w-[26rem] gap-12">
				<DialogHeader>
					<DialogTitle>{t("gateway.people.removeTitle", { name: person.name })}</DialogTitle>
					<DialogDescription>{t("gateway.people.removeDescription")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" tabIndex={0} onClick={onCancel}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						tabIndex={0}
						data-testid="gateway-remove-confirm"
						onClick={onConfirm}
					>
						{t("gateway.people.remove")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function PeopleSection({ state, act }: { state: GatewayState; act: GatewayAct }) {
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
						spawner={state.spawner?.kind}
						act={act}
						onRemove={setRemoving}
					/>
				))}
			</ul>
			{removing ? (
				<RemoveDialog
					person={removing}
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

function JoinsSection({ pending, act }: { pending: readonly PendingJoin[]; act: GatewayAct }) {
	const t = useT();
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
							<span className="tr-title-compact text-text-default">{join.personName}</span>
							<span className="tr-text-metadata text-text-muted">{join.deviceName}</span>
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
								onClick={() => act("approve", { joinId: join.id })}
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
		</Section>
	);
}

function CopyLink({ link }: { link: string }) {
	const t = useT();
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-center gap-8">
			<input
				readOnly
				data-testid="gateway-invite-link"
				value={link}
				aria-label={t("gateway.invites.link")}
				className={FIELD}
			/>
			<Button
				variant="outline"
				size="l"
				iconLeft={copied ? RiCheckLine : RiFileCopyLine}
				onClick={() => {
					void copyText(link).then(setCopied);
				}}
			>
				{t(copied ? "common.copied" : "common.copy")}
			</Button>
		</div>
	);
}

function InvitesSection({
	invites,
	inviteLink,
	act,
	invite,
}: {
	invites: readonly AccessInviteSummary[];
	inviteLink: string | null;
	act: GatewayAct;
	invite: (admin: boolean) => void;
}) {
	const t = useT();
	const [admin, setAdmin] = useState(false);
	return (
		<Section
			testId="gateway-invites"
			title={t("gateway.invites.title")}
			description={t("gateway.invites.description")}
		>
			<div className="flex flex-wrap items-center gap-12">
				<Button
					size="l"
					iconLeft={RiAddLine}
					data-testid="gateway-invite-create"
					onClick={() => invite(admin)}
				>
					{t("gateway.invites.create")}
				</Button>
				<span className="flex items-center gap-8 tr-text-ui text-text-default">
					<Switch checked={admin} label={t("gateway.invites.admin")} onCheckedChange={setAdmin} />
					{t("gateway.invites.admin")}
				</span>
			</div>
			{inviteLink ? <CopyLink link={inviteLink} /> : null}
			{invites.length > 0 ? (
				<ul className="flex flex-col">
					{invites.map((live) => (
						<li key={live.id} data-testid="gateway-invite" className={ROW}>
							<span className="flex items-center gap-8 tr-text-ui text-text-default">
								{t("gateway.invites.expires", { time: formatTime(t, live.expiresAt) })}
								{live.role === "owner" ? <Tag>{t("gateway.people.admin")}</Tag> : null}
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
	const ready = name.trim() !== "" && baseUrl.trim() !== "" && (previous !== null || apiKey !== "");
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
					className={FIELD}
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
					className={FIELD}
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
					placeholder={previous ? t("gateway.providers.field.apiKeyKeep") : ""}
					onChange={(event) => setApiKey(event.target.value)}
					className={FIELD}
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
					className={FIELD}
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
	const changed = chosen !== null && JSON.stringify(chosen) !== JSON.stringify(setting);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (chosen && changed) act("spawner", chosen);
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
								className={FIELD}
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
								className={FIELD}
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
				<PeopleSection state={state} act={act} />
				<InvitesSection
					invites={state.access.invites}
					inviteLink={inviteLink}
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
