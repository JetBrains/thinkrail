import { GATEWAY_ROUTE, type GatewayState } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { useCallback, useEffect, useState } from "react";
import { inviteLink } from "@/access";
import {
	fetchGatewayState,
	GatewayRequestError,
	type HostDestination,
	openHost,
	postGateway,
} from "./api";
import {
	type CreatedInvite,
	type GatewayAct,
	GatewayAdminView,
	type GatewayAdminViewProps,
} from "./GatewayAdmin";

const POLL_MS = 5_000;

/** The words for a refused admin action. */
export function gatewayErrorKey(error: unknown): MessageKey {
	switch (error instanceof GatewayRequestError ? error.code : null) {
		case "invalid-request":
			return "gateway.error.invalidRequest";
		case "forbidden":
			return "gateway.error.forbidden";
		case "not-found":
			return "gateway.error.notFound";
		case "host-failed":
			return "gateway.error.hostFailed";
		case "host-stopped":
			return "gateway.hostStopped";
		case "unreachable":
			return "gateway.error.unreachable";
		default:
			return "gateway.error.failed";
	}
}

const isHostStopped = (error: unknown): boolean =>
	error instanceof GatewayRequestError && error.code === "host-stopped";

const openErrorKey = (error: unknown): MessageKey =>
	isHostStopped(error) ? "gateway.hostStopped" : "gateway.openFailed";

/** The admin surface wired to the gateway: loaded at once, refreshed every few seconds and after each action. */
export function GatewayApp() {
	const t = useT();
	const [state, setState] = useState<GatewayState | null>(null);
	const [failed, setFailed] = useState(false);
	const [error, setError] = useState<MessageKey | null>(null);
	const [link, setLink] = useState<CreatedInvite | null>(null);

	useEffect(() => {
		let stopped = false;
		const load = () => {
			fetchGatewayState()
				.then((next) => {
					if (stopped) return;
					setState(next);
					setFailed(false);
				})
				.catch(() => {
					if (!stopped) setFailed(true);
				});
		};
		load();
		const timer = setInterval(load, POLL_MS);
		return () => {
			stopped = true;
			clearInterval(timer);
		};
	}, []);

	const act: GatewayAct = (route, params) => {
		setError(null);
		postGateway(route, params)
			.then(setState)
			.catch((err: unknown) => setError(gatewayErrorKey(err)));
	};
	const openWorkspace = () => {
		setError(null);
		openHost().catch((err: unknown) => setError(openErrorKey(err)));
	};
	const invite: GatewayAdminViewProps["invite"] = (params) => {
		setError(null);
		postGateway("invite", params)
			.then((result) => {
				setState(result.state);
				setLink({
					inviteId: result.invite.inviteId,
					link: inviteLink(
						location.origin,
						result.invite.token,
						result.state.access.linkFingerprint,
						{ forPerson: params.forPersonId !== undefined },
					),
					...(params.forPersonId ? { forPersonId: params.forPersonId } : {}),
				});
			})
			.catch((err: unknown) => setError(gatewayErrorKey(err)));
	};

	if (!state) {
		return (
			<main
				data-testid="gateway-loading"
				className="flex min-h-dvh flex-col items-center justify-center gap-12 bg-container-workspace-bg p-16"
			>
				{failed ? (
					<p className="tr-text-ui text-text-muted">{t("gateway.loadFailed")}</p>
				) : (
					<GatewayWaiting label={t("gateway.loading")} />
				)}
			</main>
		);
	}
	return (
		<GatewayAdminView
			state={state}
			inviteLink={link}
			error={error}
			act={act}
			invite={invite}
			openWorkspace={openWorkspace}
		/>
	);
}

function GatewayWaiting({ label }: { label: string }) {
	return (
		<div className="flex w-full max-w-sm flex-col gap-12" data-testid="gateway-waiting">
			<p className="tr-text-ui text-center text-text-muted">{label}</p>
			<SkeletonRows rows={4} label={label} />
		</div>
	);
}

/** Loads the page again, which signs in first: the gateway may have restarted since. */
const openAgain = (samePlace: boolean): void =>
	samePlace ? location.reload() : location.assign(GATEWAY_ROUTE);

/** A signed-in person on their way to a host: their own (no admin), or the one a share link or an ended session named. */
export function GatewayOpenHost({ destination = null }: { destination?: HostDestination | null }) {
	const t = useT();
	const [failed, setFailed] = useState<
		"failed" | "not-shared" | { readonly stopped: HostDestination | null } | null
	>(null);
	const open = useCallback((to: HostDestination | null) => {
		setFailed(null);
		openHost(to).catch((error: unknown) => {
			const refused =
				to !== null && error instanceof GatewayRequestError && error.code === "forbidden";
			setFailed(refused ? "not-shared" : isHostStopped(error) ? { stopped: to } : "failed");
		});
	}, []);

	useEffect(() => open(destination), [open, destination]);

	return (
		<main
			data-testid="gateway-opening"
			className="flex min-h-dvh flex-col items-center justify-center gap-12 bg-container-workspace-bg p-16"
		>
			{failed === "not-shared" ? (
				<div data-testid="gateway-not-shared" className="flex flex-col items-center gap-12">
					<p role="alert" className="tr-text-ui text-text-muted">
						{t("gateway.notShared")}
					</p>
					<Button variant="outline" data-testid="gateway-open-own" onClick={() => open(null)}>
						{t("gateway.openWorkspace")}
					</Button>
				</div>
			) : failed !== null && typeof failed === "object" ? (
				<div data-testid="gateway-host-stopped" className="flex flex-col items-center gap-12">
					<p role="alert" className="tr-text-ui text-text-muted">
						{t("gateway.hostStopped")}
					</p>
					<Button
						variant="outline"
						data-testid="gateway-open-again"
						onClick={() => openAgain(failed.stopped === destination)}
					>
						{t("gateway.tryAgain")}
					</Button>
				</div>
			) : failed ? (
				<p role="alert" className="tr-text-ui text-text-muted">
					{t("gateway.openFailed")}
				</p>
			) : (
				<GatewayWaiting label={t("gateway.opening")} />
			)}
		</main>
	);
}

/** While the team server has not said who this browser is. */
export function GatewayUnanswered() {
	const t = useT();
	return (
		<main className="flex min-h-dvh flex-col items-center justify-center bg-container-workspace-bg p-16">
			<GatewayWaiting label={t("gateway.loadFailed")} />
		</main>
	);
}
