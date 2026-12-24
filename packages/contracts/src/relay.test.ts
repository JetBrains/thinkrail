import { expect, test } from "bun:test";
import { parseRelayUrl } from "./relay";

const KEY = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";

test("a relay URL names the link endpoint and pins the relay key from its fragment", () => {
	expect(parseRelayUrl(`wss://203.0.113.5#${KEY}`)).toEqual({
		url: `wss://203.0.113.5#${KEY}`,
		linkUrl: "wss://203.0.113.5/relay/link",
		key: KEY,
	});
	expect(parseRelayUrl(` https://relay.example.com:8443/#${KEY} `)).toEqual({
		url: `wss://relay.example.com:8443#${KEY}`,
		linkUrl: "wss://relay.example.com:8443/relay/link",
		key: KEY,
	});
	expect(parseRelayUrl(`http://127.0.0.1:9000#${KEY}`)?.linkUrl).toBe(
		"ws://127.0.0.1:9000/relay/link",
	);
});

test("a relay URL without its key, with a path or query, or of another scheme is refused", () => {
	expect(parseRelayUrl("wss://203.0.113.5")).toBeNull();
	expect(parseRelayUrl(`wss://203.0.113.5#${KEY.slice(1)}`)).toBeNull();
	expect(parseRelayUrl(`wss://203.0.113.5/relay#${KEY}`)).toBeNull();
	expect(parseRelayUrl(`wss://203.0.113.5/?x=1#${KEY}`)).toBeNull();
	expect(parseRelayUrl(`wss://me:secret@203.0.113.5#${KEY}`)).toBeNull();
	expect(parseRelayUrl(`ftp://203.0.113.5#${KEY}`)).toBeNull();
	expect(parseRelayUrl("not a url")).toBeNull();
});
