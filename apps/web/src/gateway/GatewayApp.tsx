import type { GatewayState } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { useEffect, useState } from "react";
import { inviteLink } from "@/access";
import { fetchGatewayState, GatewayRequestError, openMyHost, postGateway } from "./api";
import { type GatewayAct, GatewayAdminView } from "./GatewayAdmin";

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
		case "unreachable":
			return "gateway.error.unreachable";
		default:
			return "gateway.error.failed";
	}
}

/** The admin surface wired to the gateway: loaded at once, refreshed every few seconds and after each action. */
export function GatewayApp() {
	const t = useT();
	const [state, setState] = useState<GatewayState | null>(null);
	const [failed, setFailed] = useState(false);
	const [error, setError] = useState<MessageKey | null>(null);
	const [link, setLink] = useState<string | null>(null);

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
		openMyHost().catch(() => setError("gateway.openFailed"));
	};
	const invite = (admin: boolean) => {
		setError(null);
		postGateway("invite", { admin })
			.then((result) => {
				setState(result.state);
				setLink(
					inviteLink(location.origin, result.invite.token, result.state.access.linkFingerprint),
				);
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
					<SkeletonRows rows={4} />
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

/** A signed-in person who is no admin: straight on to their own host's origin. */
export function GatewayOpenHost() {
	const t = useT();
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		openMyHost().catch(() => setFailed(true));
	}, []);

	return (
		<main
			data-testid="gateway-opening"
			className="flex min-h-dvh flex-col items-center justify-center gap-12 bg-container-workspace-bg p-16"
		>
			{failed ? (
				<p role="alert" className="tr-text-ui text-text-muted">
					{t("gateway.openFailed")}
				</p>
			) : (
				<SkeletonRows rows={4} />
			)}
		</main>
	);
}
