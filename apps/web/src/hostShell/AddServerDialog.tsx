import { RiAlertLine } from "@remixicon/react";
import {
	ACCESS_LINK_DEVICE_KEY,
	ACCESS_LINK_NAME_KEY,
	ACCESS_LINK_TOKEN_KEY,
	CLAIM_PATH,
	JOIN_PATH,
	type NativeHostShellBridge,
	normalizeAccessName,
	type ShellAddError,
	type ShellAdding,
	type ShellAddResult,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { inputClass } from "@thinkrail/ui/input";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";

const ERROR_KEY = {
	"invalid-link": "hostShell.add.error.invalidLink",
	"wrong-host": "hostShell.add.error.wrongHost",
	unreachable: "hostShell.add.error.unreachable",
	denied: "hostShell.add.error.denied",
	expired: "hostShell.add.error.expired",
	"already-added": "hostShell.add.error.alreadyAdded",
	busy: "hostShell.add.error.busy",
	refused: "hostShell.add.error.refused",
	"ssh-failed": "hostShell.add.error.sshFailed",
	"install-failed": "hostShell.add.error.installFailed",
	"update-needed": "hostShell.add.error.updateNeeded",
	failed: "hostShell.add.error.failed",
} satisfies Record<ShellAddError, MessageKey>;

const STEP_KEY = {
	connecting: "hostShell.add.step.connecting",
	installing: "hostShell.add.step.installing",
	starting: "hostShell.add.step.starting",
	pairing: "hostShell.add.step.pairing",
	pending: "hostShell.add.step.pending",
} satisfies Record<ShellAdding["step"], MessageKey>;

/** The host was added, but the server stops it at logout until this command runs there. */
export function KeepRunningDialog({ command, onClose }: { command: string; onClose: () => void }) {
	const t = useT();
	return (
		<Dialog open onOpenChange={onClose}>
			<DialogContent data-testid="keep-running-dialog" size="md" className="gap-12">
				<DialogHeader>
					<DialogTitle>{t("hostShell.keepRunning.title")}</DialogTitle>
					<DialogDescription>{t("hostShell.keepRunning.description")}</DialogDescription>
				</DialogHeader>
				<code
					data-testid="keep-running-command"
					className="select-text rounded-md border border-border-muted bg-container-content-bg px-12 py-8 tr-code-text text-text-default"
				>
					{command}
				</code>
				<DialogFooter>
					<Button data-testid="keep-running-done" onClick={onClose}>
						{t("common.done")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

type Failure = Extract<ShellAddResult, { ok: false }>;

/** The name a pasted link proposes for the new person it makes ("" for none); null when it makes no person. */
export function newPersonName(link: string): string | null {
	try {
		const { pathname, hash } = new URL(link.trim());
		const fragment = new URLSearchParams(hash.slice(1));
		if (!fragment.get(ACCESS_LINK_TOKEN_KEY)) return null;
		if (pathname === CLAIM_PATH) return "";
		return pathname === JOIN_PATH && fragment.get(ACCESS_LINK_DEVICE_KEY) !== "1"
			? (fragment.get(ACCESS_LINK_NAME_KEY) ?? "")
			: null;
	} catch {
		return null;
	}
}

function Field({
	label,
	value,
	onChange,
	testId,
	placeholder,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	testId: string;
	placeholder?: string;
}) {
	const id = useId();
	return (
		<label htmlFor={id} className="flex flex-col gap-4">
			<span className="tr-title-compact text-text-default">{label}</span>
			<input
				id={id}
				data-testid={testId}
				autoComplete="off"
				spellCheck={false}
				value={value}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
				className={inputClass("l", "w-full min-w-0")}
			/>
		</label>
	);
}

export function Progress({ adding }: { adding: ShellAdding }) {
	const t = useT();
	return (
		<div data-testid="add-server-progress" role="status" className="flex flex-col gap-8">
			<p className="tr-text-ui text-text-muted">{t(STEP_KEY[adding.step])}</p>
			{adding.code ? (
				<div className="flex flex-col items-center gap-8 rounded-md border border-border-muted bg-container-content-bg px-12 py-16">
					<span className="tr-text-metadata text-text-muted">{t("hostShell.add.codeLabel")}</span>
					<span data-testid="add-server-code" className="tr-code-otp text-text-default">
						{adding.code}
					</span>
				</div>
			) : null}
		</div>
	);
}

/** Add server: paste a claim or invite link, or bring a host up on a machine from `~/.ssh/config`. */
export function AddServerDialog({
	bridge,
	adding,
	onKeepRunning,
	onClose,
}: {
	bridge: NativeHostShellBridge;
	adding: ShellAdding | undefined;
	/** The added host stops at logout until this command runs there; told even after the dialog was closed. */
	onKeepRunning: (command: string) => void;
	onClose: () => void;
}) {
	const t = useT();
	const [mode, setMode] = useState<"link" | "ssh">("link");
	const [link, setLink] = useState("");
	const [typedName, setTypedName] = useState<string | null>(null);
	const [deviceName, setDeviceName] = useState(() => t("hostShell.add.deviceDefault"));
	const [aliases, setAliases] = useState<string[] | null>(null);
	const [alias, setAlias] = useState<string | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);
	const mountedRef = useRef(false);
	const updateNeeded = mode === "ssh" && failure?.error === "update-needed";
	const proposedName = newPersonName(link);
	const personName = typedName ?? proposedName ?? "";
	const person = proposedName === null ? "" : normalizeAccessName(personName);
	const device = normalizeAccessName(deviceName);

	useEffect(() => {
		if (mode !== "ssh" || aliases !== null) return;
		bridge
			.sshHosts()
			.then(setAliases)
			.catch(() => setAliases([]));
	}, [aliases, bridge, mode]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const changeLink = (next: string) => {
		if (next.trim() !== link.trim()) setTypedName(null);
		setLink(next);
	};

	const finish = (result: ShellAddResult) => {
		if (result.ok && result.keepRunning) onKeepRunning(result.keepRunning);
		if (!mountedRef.current) return;
		setBusy(false);
		if (result.ok) onClose();
		else setFailure(result);
	};
	const fail = () => finish({ ok: false, error: "failed" });

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		setFailure(null);
		if (mode === "link") {
			if (!link.trim() || person === null || !device) return;
			setBusy(true);
			bridge
				.addByLink({
					link: link.trim(),
					deviceName: device,
					...(person ? { personName: person } : {}),
				})
				.then(finish, fail);
			return;
		}
		if (!alias) return;
		setBusy(true);
		bridge.addBySsh(alias, { update: updateNeeded }).then(finish, fail);
	};

	const switchMode = (next: "link" | "ssh") => {
		setMode(next);
		setFailure(null);
	};

	const close = (open: boolean) => {
		if (open) return;
		if (busy) void bridge.cancelAdd();
		onClose();
	};

	const ready =
		mode === "link" ? Boolean(link.trim()) && person !== null && Boolean(device) : alias !== null;

	return (
		<Dialog open onOpenChange={close}>
			<DialogContent data-testid="add-server-dialog" size="md" className="gap-12">
				<DialogHeader>
					<DialogTitle>{t("hostShell.add.title")}</DialogTitle>
					<DialogDescription>{t("hostShell.add.description")}</DialogDescription>
				</DialogHeader>
				<div className="flex gap-4">
					<ToggleSegment
						testid="add-server-mode-link"
						label={t("hostShell.add.mode.link")}
						active={mode === "link"}
						disabled={busy}
						onClick={() => switchMode("link")}
					/>
					<ToggleSegment
						testid="add-server-mode-ssh"
						label={t("hostShell.add.mode.ssh")}
						active={mode === "ssh"}
						disabled={busy}
						onClick={() => switchMode("ssh")}
					/>
				</div>
				<form className="flex flex-col gap-12" onSubmit={submit}>
					{mode === "link" ? (
						<>
							<Field
								label={t("hostShell.add.link")}
								value={link}
								onChange={changeLink}
								testId="add-server-link"
								placeholder={t("hostShell.add.linkPlaceholder")}
							/>
							{proposedName !== null ? (
								<Field
									label={t("hostShell.add.personName")}
									value={personName}
									onChange={setTypedName}
									testId="add-server-person"
								/>
							) : null}
							<Field
								label={t("hostShell.add.deviceName")}
								value={deviceName}
								onChange={setDeviceName}
								testId="add-server-device"
							/>
						</>
					) : (
						<div className="flex flex-col gap-8">
							<p className="tr-text-ui text-text-muted">{t("hostShell.add.sshDescription")}</p>
							{aliases === null ? null : aliases.length === 0 ? (
								<p data-testid="add-server-no-ssh" className="tr-text-ui text-text-muted">
									{t("hostShell.add.sshNone")}
								</p>
							) : (
								<div className="flex flex-wrap gap-4">
									{aliases.map((name) => (
										<ToggleSegment
											key={name}
											testid="add-server-ssh-host"
											label={name}
											active={alias === name}
											disabled={busy}
											onClick={() => {
												setAlias(name);
												setFailure(null);
											}}
										/>
									))}
								</div>
							)}
						</div>
					)}
					{busy && adding ? <Progress adding={adding} /> : null}
					{failure ? (
						<p
							role="alert"
							data-testid="add-server-error"
							className="flex items-start gap-8 text-feedback-error tr-text-ui"
						>
							<RiAlertLine className="mt-2 size-16 shrink-0" />
							<span className="min-w-0">
								{t(ERROR_KEY[failure.error])}
								{failure.detail ? (
									<code className="mt-4 block tr-code-text text-text-muted">{failure.detail}</code>
								) : null}
							</span>
						</p>
					) : null}
					<DialogFooter>
						<Button variant="outline" onClick={() => close(false)}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" data-testid="add-server-submit" disabled={!ready} loading={busy}>
							{t(updateNeeded ? "hostShell.add.updateSubmit" : "hostShell.add.submit")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
