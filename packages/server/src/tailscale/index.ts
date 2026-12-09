export { createTailscaleDetector, type TailscaleDetection, type TailscaleDetector } from "./detect";
export {
	createLocalApi,
	type LocalApi,
	type LocalApiOptions,
	type TailscaleStatus,
	type TailscaleWhois,
} from "./localApi";
export { isTailnetAddress, tailnetWhoisAddress } from "./peer";
export { identityFromServeHeaders, type ServeIdentity } from "./serveHeaders";
