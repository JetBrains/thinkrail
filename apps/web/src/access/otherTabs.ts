const CHANNEL = "thinkrail.access";

/** Tells this browser's locked pages of the same host that a page is signed in now. */
export function announceSignedIn(): void {
	const channel = new BroadcastChannel(CHANNEL);
	channel.postMessage("signed-in");
	channel.close();
}

export function onSignedInElsewhere(listener: () => void): () => void {
	const channel = new BroadcastChannel(CHANNEL);
	channel.onmessage = listener;
	return () => channel.close();
}
