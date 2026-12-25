import { RiAlertLine, RiLockLine, RiShieldKeyholeLine, RiWifiOffLine } from "@remixicon/react";
import type { AccessWhoami } from "@thinkrail/contracts";
import { ACCESS_ROUTE, normalizeAccessName } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { inputClass } from "@thinkrail/ui/input";
import {
	type FormEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { isLoopbackHost } from "../lib";
import { AccessRequestError, fetchWhoami } from "./api";
import type { AccessBoot, AccessLink } from "./boot";
import { hasDeviceCrypto } from "./deviceKey";
import { deviceNameGuess } from "./deviceName";
import { accessEndpoint } from "./endpoint";
import {
	accessErrorKey,
	claimHost,
	joinStatus,
	openApp,
	reopenPage,
	requestGatewayJoin,
	requestJoin,
	signInAfterJoin,
} from "./linkFlows";
import { onSignedInElsewhere } from "./otherTabs";
import { keptLock, subscribeKeptLock } from "./watch";

const JOIN_POLL_MS = 2_000;
const TAILNET_POLL_MS = 5_000;
function AccessFrame({
	testId,
	icon,
	title,
	description,
	children,
}: {
	testId: string;
	icon: ReactNode;
	title: string;
	description?: string;
	children?: ReactNode;
}) {
	return (
		<main
			data-testid={testId}
			className="flex min-h-dvh items-center justify-center bg-container-workspace-bg p-16"
		>
			<section className="flex w-full max-w-[28rem] flex-col gap-16 rounded-lg border border-border-muted bg-container-elevated-bg p-24">
				<header className="flex flex-col gap-8">
					<span className="text-primary">{icon}</span>
					<h1 className="tr-title-dialog text-text-default">{title}</h1>
					{description ? <p className="tr-text-ui text-text-muted">{description}</p> : null}
				</header>
				{children}
			</section>
		</main>
	);
}

function Fingerprint({ who }: { who: AccessWhoami }) {
	const t = useT();
	return (
		<div className="flex flex-col gap-4 rounded-md border border-border-muted bg-container-content-bg px-12 py-8">
			<span className="tr-text-metadata text-text-muted">
				{t("access.fingerprint.label", { host: who.hostName })}
			</span>
			<code data-testid="access-fingerprint" className="tr-code-text text-text-default">
				{who.fingerprint}
			</code>
		</div>
	);
}

function NameField({
	label,
	value,
	onChange,
	testId,
	autoFocus,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	testId: string;
	autoFocus?: boolean;
}) {
	const id = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (autoFocus) inputRef.current?.focus();
	}, [autoFocus]);
	return (
		<label htmlFor={id} className="flex flex-col gap-4">
			<span className="tr-title-compact text-text-default">{label}</span>
			<input
				ref={inputRef}
				id={id}
				data-testid={testId}
				autoComplete="off"
				spellCheck={false}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				className={inputClass("l", "w-full min-w-0")}
			/>
		</label>
	);
}

function ErrorLine({ message }: { message: MessageKey | null }) {
	const t = useT();
	if (!message) return null;
	return (
		<p
			role="alert"
			data-testid="access-error"
			className="flex items-start gap-8 text-feedback-error tr-text-ui"
		>
			<RiAlertLine className="mt-2 size-16 shrink-0" />
			<span className="min-w-0">{t(message)}</span>
		</p>
	);
}

function lockedDescription(): MessageKey {
	if (accessEndpoint().route !== ACCESS_ROUTE) return "access.locked.description";
	return isLoopbackHost(globalThis.location?.hostname ?? "")
		? "access.locked.localDescription"
		: "access.locked.hostDescription";
}

function lockedCopy(tailnet: AccessWhoami["tailnet"]): {
	title: MessageKey;
	description: MessageKey;
} {
	if (tailnet?.status === "pending") {
		return {
			title: "access.tailnet.pendingTitle",
			description: "access.tailnet.pendingDescription",
		};
	}
	if (tailnet?.status === "denied") {
		return { title: "access.tailnet.deniedTitle", description: "access.tailnet.deniedDescription" };
	}
	return { title: "access.locked.title", description: lockedDescription() };
}

/** Locked, or a tailnet login waiting for the owner; opens the app once approved or signed in from another tab. */
export function LockedPage({ who }: { who: AccessWhoami }) {
	const t = useT();
	const [tailnet, setTailnet] = useState(who.tailnet);
	const waiting = tailnet?.status === "pending";
	useEffect(() => {
		let stopped = false;
		const check = () => {
			fetchWhoami()
				.then((next) => {
					if (stopped) return;
					if (next.principal.kind !== "anonymous") {
						stopped = true;
						reopenPage();
					} else setTailnet(next.tailnet);
				})
				.catch(() => {});
		};
		const timer = waiting ? setInterval(check, TAILNET_POLL_MS) : undefined;
		const stopListening = onSignedInElsewhere(check);
		return () => {
			stopped = true;
			clearInterval(timer);
			stopListening();
		};
	}, [waiting]);
	const copy = lockedCopy(tailnet);
	return (
		<AccessFrame
			testId={tailnet ? `access-tailnet-${tailnet.status}` : "access-locked"}
			icon={<RiLockLine className="size-24" />}
			title={t(copy.title)}
			description={t(copy.description, { login: tailnet?.loginName ?? "" })}
		>
			<Fingerprint who={who} />
		</AccessFrame>
	);
}

/** Covers the owner's page while a restarted host does not know it; the page below stays as it was. */
export function KeptLock() {
	const t = useT();
	const who = useSyncExternalStore(subscribeKeptLock, keptLock);
	const dialogRef = useRef<HTMLDialogElement>(null);
	const locked = who !== null;
	useEffect(() => {
		const dialog = dialogRef.current;
		if (!locked || !dialog) return;
		dialog.showModal();
		return () => dialog.close();
	}, [locked]);
	if (!who) return null;
	return (
		<dialog
			ref={dialogRef}
			onCancel={(event) => event.preventDefault()}
			onClose={({ currentTarget }) => {
				if (currentTarget.isConnected && !currentTarget.open) currentTarget.showModal();
			}}
			className="pointer-events-auto m-0 size-full max-h-none max-w-none p-0"
		>
			<AccessFrame
				testId="access-kept"
				icon={<RiLockLine className="size-24" />}
				title={t("access.kept.title")}
				description={t("access.kept.description")}
			>
				<Fingerprint who={who} />
			</AccessFrame>
		</dialog>
	);
}

function InsecurePage({ who }: { who: AccessWhoami }) {
	const t = useT();
	return (
		<AccessFrame
			testId="access-insecure"
			icon={<RiAlertLine className="size-24" />}
			title={t("access.insecure.title")}
			description={t("access.insecure.description")}
		>
			<OpenAppButton who={who} />
		</AccessFrame>
	);
}

interface FormState {
	readonly busy: boolean;
	readonly error: MessageKey | null;
}

function ClaimPage({ who, link }: { who: AccessWhoami; link: AccessLink }) {
	const t = useT();
	const [personName, setPersonName] = useState("");
	const [deviceName, setDeviceName] = useState(() => deviceNameGuess(t, navigator.userAgent));
	const [state, setState] = useState<FormState>({ busy: false, error: null });
	const [claimed, setClaimed] = useState(false);
	const person = normalizeAccessName(personName);
	const device = normalizeAccessName(deviceName);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!person || !device || state.busy) return;
		setState({ busy: true, error: null });
		const claiming = claimed
			? Promise.resolve()
			: claimHost(who, link, { personName: person, deviceName: device });
		claiming
			.then(() => {
				setClaimed(true);
				return signInAfterJoin(who);
			})
			.then(() => openApp(link.route))
			.catch((error: unknown) => setState({ busy: false, error: accessErrorKey(error) }));
	};

	return (
		<AccessFrame
			testId="access-claim"
			icon={<RiShieldKeyholeLine className="size-24" />}
			title={t("access.claim.title")}
			description={t("access.claim.description")}
		>
			<Fingerprint who={who} />
			<form className="flex flex-col gap-12" onSubmit={submit}>
				<NameField
					label={t("access.field.personName")}
					value={personName}
					onChange={setPersonName}
					testId="access-person-name"
					autoFocus
				/>
				<NameField
					label={t("access.field.deviceName")}
					value={deviceName}
					onChange={setDeviceName}
					testId="access-device-name"
				/>
				<ErrorLine message={state.error} />
				<Button
					type="submit"
					data-testid="access-submit"
					disabled={!person || !device}
					loading={state.busy}
				>
					{t("access.claim.submit")}
				</Button>
			</form>
		</AccessFrame>
	);
}

type JoinPhase =
	| { readonly kind: "form"; readonly busy: boolean; readonly error: MessageKey | null }
	| { readonly kind: "pending"; readonly joinId: string; readonly code: string }
	| { readonly kind: "approved" }
	| { readonly kind: "denied" }
	| { readonly kind: "expired" }
	| { readonly kind: "failed"; readonly error: MessageKey; readonly joined: boolean };

function JoinPending({ code }: { code: string }) {
	const t = useT();
	return (
		<div className="flex flex-col items-center gap-8 rounded-md border border-border-muted bg-container-content-bg px-12 py-16">
			<span className="tr-text-metadata text-text-muted">{t("access.join.codeLabel")}</span>
			<span data-testid="access-join-code" className="tr-code-otp text-text-default">
				{code}
			</span>
		</div>
	);
}

/** The join's next phase once the host decided, or null while it still waits (or did not answer). */
async function pollJoin(joinId: string): Promise<JoinPhase | null> {
	let status: Awaited<ReturnType<typeof joinStatus>>;
	try {
		status = await joinStatus(joinId);
	} catch (error) {
		return error instanceof AccessRequestError && error.code === "unknown-join"
			? { kind: "expired" }
			: null;
	}
	return status === "pending" ? null : { kind: status };
}

function joinPhaseCopy(phase: JoinPhase): { title: MessageKey; description: MessageKey } | null {
	switch (phase.kind) {
		case "pending":
			return { title: "access.join.pendingTitle", description: "access.join.pendingDescription" };
		case "approved":
			return { title: "access.join.approvedTitle", description: "access.join.approvedDescription" };
		case "denied":
			return { title: "access.join.deniedTitle", description: "access.join.deniedDescription" };
		case "expired":
			return { title: "access.join.expiredTitle", description: "access.join.expiredDescription" };
		default:
			return null;
	}
}

type LinkBoot = Extract<AccessBoot, { kind: "link" }>;

function startPhase(share: LinkBoot["share"]): JoinPhase {
	if (!share) return { kind: "form", busy: false, error: null };
	return share.status === "pending"
		? { kind: "pending", joinId: share.joinId, code: share.code }
		: { kind: "failed", error: share.error, joined: false };
}

/** The way back for a signed-in person, whose app works whatever comes of the link. */
function OpenAppButton({ who }: { who: AccessWhoami }) {
	const t = useT();
	if (who.principal.kind === "anonymous") return null;
	return (
		<Button variant="outline" data-testid="access-open-app" onClick={() => openApp()}>
			{t("access.openApp")}
		</Button>
	);
}

function JoinPage({ who, link, share }: Pick<LinkBoot, "who" | "link" | "share">) {
	const t = useT();
	const gateway = who.gatewayGuest === true;
	const known = gateway || share !== undefined;
	const [personName, setPersonName] = useState(link.name ?? "");
	const [deviceName, setDeviceName] = useState(() => deviceNameGuess(t, navigator.userAgent));
	const [phase, setPhase] = useState<JoinPhase>(() => startPhase(share));
	const person = link.forPerson ? "" : normalizeAccessName(personName);
	const device = gateway ? "" : normalizeAccessName(deviceName);
	const pendingId = phase.kind === "pending" ? phase.joinId : null;

	useEffect(() => {
		if (pendingId === null) return;
		let stopped = false;
		const timer = setInterval(() => {
			void pollJoin(pendingId).then((next) => {
				if (stopped || !next) return;
				stopped = true;
				setPhase(next);
			});
		}, JOIN_POLL_MS);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, [pendingId]);

	const approved = phase.kind === "approved";
	useEffect(() => {
		if (!approved) return;
		(known ? Promise.resolve() : signInAfterJoin(who))
			.then(() => openApp(link.route))
			.catch((error: unknown) =>
				setPhase({ kind: "failed", error: accessErrorKey(error), joined: true }),
			);
	}, [approved, known, who, link.route]);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (person === null || (!gateway && !device) || (phase.kind === "form" && phase.busy)) return;
		setPhase({ kind: "form", busy: true, error: null });
		(gateway
			? requestGatewayJoin(who, link, person || undefined)
			: requestJoin(who, link, {
					...(person ? { personName: person } : {}),
					deviceName: device ?? "",
				})
		)
			.then((start) => {
				setPhase(
					start.status === "joined"
						? { kind: "approved" }
						: { kind: "pending", joinId: start.joinId, code: start.code },
				);
			})
			.catch((error: unknown) =>
				setPhase({ kind: "form", busy: false, error: accessErrorKey(error) }),
			);
	};

	const copy = joinPhaseCopy(phase);
	if (phase.kind === "failed") {
		return (
			<AccessFrame
				testId="access-join"
				icon={<RiAlertLine className="size-24" />}
				title={t("access.join.title")}
			>
				<ErrorLine message={phase.error} />
				{phase.joined ? (
					<Button data-testid="access-retry" onClick={() => setPhase({ kind: "approved" })}>
						{t("common.retry")}
					</Button>
				) : null}
				<OpenAppButton who={who} />
			</AccessFrame>
		);
	}
	if (copy) {
		return (
			<AccessFrame
				testId="access-join"
				icon={<RiShieldKeyholeLine className="size-24" />}
				title={t(copy.title)}
				description={t(copy.description)}
			>
				<div data-testid={`access-join-${phase.kind}`} className="flex flex-col gap-12">
					{phase.kind === "pending" ? <JoinPending code={phase.code} /> : null}
					<Fingerprint who={who} />
					<OpenAppButton who={who} />
				</div>
			</AccessFrame>
		);
	}
	const busy = phase.kind === "form" && phase.busy;
	return (
		<AccessFrame
			testId="access-join"
			icon={<RiShieldKeyholeLine className="size-24" />}
			title={t("access.join.title")}
			description={t(
				gateway
					? "access.join.gatewayDescription"
					: link.forPerson
						? "access.join.deviceDescription"
						: "access.join.personDescription",
			)}
		>
			<Fingerprint who={who} />
			<form className="flex flex-col gap-12" onSubmit={submit}>
				{link.forPerson ? null : (
					<NameField
						label={t("access.field.personName")}
						value={personName}
						onChange={setPersonName}
						testId="access-person-name"
						autoFocus
					/>
				)}
				{gateway ? null : (
					<NameField
						label={t("access.field.deviceName")}
						value={deviceName}
						onChange={setDeviceName}
						testId="access-device-name"
						autoFocus={link.forPerson}
					/>
				)}
				<ErrorLine message={phase.kind === "form" ? phase.error : null} />
				<Button
					type="submit"
					data-testid="access-submit"
					disabled={person === null || (!gateway && !device)}
					loading={busy}
				>
					{t("access.join.submit")}
				</Button>
			</form>
		</AccessFrame>
	);
}

function WrongHostPage({ who }: { who: AccessWhoami }) {
	const t = useT();
	return (
		<AccessFrame
			testId="access-wrong-host"
			icon={<RiAlertLine className="size-24" />}
			title={t("access.wrongHost.title")}
			description={t("access.wrongHost.description")}
		>
			<Fingerprint who={who} />
			<OpenAppButton who={who} />
		</AccessFrame>
	);
}

/** Shown while the host does not answer a page that holds a link, which is asked again and again. */
export function AccessUnanswered() {
	const t = useT();
	return (
		<AccessFrame
			testId="access-unanswered"
			icon={<RiWifiOffLine className="size-24" />}
			title={t("access.unanswered.title")}
			description={t("access.unanswered.description")}
		/>
	);
}

/** The full-window page a browser sees before the app: Locked, or a claim or invite link it opened. */
export function AccessScreen({ boot }: { boot: Exclude<AccessBoot, { kind: "app" }> }) {
	if (boot.kind === "locked") return <LockedPage who={boot.who} />;
	if (!hasDeviceCrypto()) return <InsecurePage who={boot.who} />;
	if (!boot.matches) return <WrongHostPage who={boot.who} />;
	return boot.link.kind === "claim" ? (
		<ClaimPage who={boot.who} link={boot.link} />
	) : (
		<JoinPage {...boot} />
	);
}
