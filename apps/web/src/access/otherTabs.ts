const CHANNEL = "thinkrail.access";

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
