import type { WsErrorCode, WsErrorReasons } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { t } from "@thinkrail/locales/react";
import { wsErrorCode, wsErrorDetail } from "./requestError";

const HOST_ERROR_KEYS: { [C in keyof WsErrorReasons]: Record<WsErrorReasons[C], MessageKey> } = {
	NOT_GIT: { "not-repository": "hostErrors.notGit.notRepository" },
	RESOURCE_UNAVAILABLE: {
		"review-snapshot": "hostErrors.resourceUnavailable.reviewSnapshot",
		"review-unstable": "hostErrors.resourceUnavailable.reviewUnstable",
	},
	PROJECT_CLONE_FAILED: {
		"destination-changed": "hostErrors.projectCloneFailed.destinationChanged",
		"parent-create-failed": "hostErrors.projectCloneFailed.parentCreateFailed",
	},
	PROJECT_CLONE_INVALID: {
		"depth-invalid": "hostErrors.projectCloneInvalid.depthInvalid",
		"destination-exists": "hostErrors.projectCloneInvalid.destinationExists",
		"name-invalid": "hostErrors.projectCloneInvalid.nameInvalid",
		"name-required": "hostErrors.projectCloneInvalid.nameRequired",
		"operation-invalid": "hostErrors.projectCloneInvalid.operationInvalid",
		"operation-running": "hostErrors.projectCloneInvalid.operationRunning",
		"parent-not-folder": "hostErrors.projectCloneInvalid.parentNotFolder",
		"parent-required": "hostErrors.projectCloneInvalid.parentRequired",
		"url-credentials": "hostErrors.projectCloneInvalid.urlCredentials",
		"url-file-remote": "hostErrors.projectCloneInvalid.urlFileRemote",
		"url-invalid": "hostErrors.projectCloneInvalid.urlInvalid",
		"url-local-path": "hostErrors.projectCloneInvalid.urlLocalPath",
		"url-path-missing": "hostErrors.projectCloneInvalid.urlPathMissing",
		"url-protocol": "hostErrors.projectCloneInvalid.urlProtocol",
		"url-required": "hostErrors.projectCloneInvalid.urlRequired",
	},
};

const KEYS_BY_CODE: Partial<Record<WsErrorCode, Partial<Record<string, MessageKey>>>> =
	HOST_ERROR_KEYS;

function hostErrorText(err: unknown): string | undefined {
	const code = wsErrorCode(err);
	const detail = wsErrorDetail(err);
	if (!code || typeof detail?.reason !== "string") return undefined;
	const reasons = Object.hasOwn(KEYS_BY_CODE, code) ? KEYS_BY_CODE[code] : undefined;
	const key = reasons && Object.hasOwn(reasons, detail.reason) ? reasons[detail.reason] : undefined;
	return key ? t(key, detail.params ?? {}) : undefined;
}

export function errorText(
	err: unknown,
	fallback = t("app.transport.requestFailedFallback"),
): string {
	const localized = hostErrorText(err);
	if (localized) return localized;
	if (err instanceof Error && err.message) return err.message;
	if (typeof err === "string" && err) return err;
	return fallback;
}
