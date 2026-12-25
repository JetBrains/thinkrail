import { describe, expect, it } from "bun:test";
import type { PresenceViewer, WireUserMessage } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExtUiPrompt } from "./ExtUiPrompt";
import { AnsweredBy, ChatPeople, ChatSelfContext, TypingLine } from "./sharedChat";
import { ChatTurnView } from "./turns";

const misha = { personId: "p_misha", name: "Misha", deviceId: "d1", device: "Laptop" };

function userRow(author?: typeof misha) {
	const message: WireUserMessage = {
		role: "user",
		content: "Add a rollback step.",
		timestamp: 1,
		...(author ? { author } : {}),
	};
	return { kind: "user" as const, id: "u1", message };
}

const render = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

const renderAs = (self: string | null, author?: typeof misha) =>
	render(
		<ChatSelfContext.Provider value={self}>
			<ChatTurnView row={userRow(author)} agentResponded={false} isFinalAnswer={false} />
		</ChatSelfContext.Provider>,
	);

describe("shared chat", () => {
	it("names a message's author and device for everyone but the author", () => {
		expect(renderAs("p_owner", misha)).toContain(">Misha · Laptop</span>");
		expect(renderAs("p_misha", misha)).not.toContain("message-author");
		expect(renderAs("p_owner")).not.toContain("message-author");
	});

	it("names who answered a question for everyone but the one who answered", () => {
		const answeredAs = (self: string | null) =>
			renderToStaticMarkup(
				<ChatSelfContext.Provider value={self}>
					<AnsweredBy author={misha} />
				</ChatSelfContext.Provider>,
			);
		expect(answeredAs("p_owner")).toContain("Answered by Misha");
		expect(answeredAs("p_misha")).toBe("");
	});

	it("shows the other viewers' initials and who is typing", () => {
		const viewers: PresenceViewer[] = [
			{ id: "p_misha", name: "Misha", owner: false, typing: true },
			{ id: "owner", name: "", owner: true, typing: true },
		];
		const people = render(<ChatPeople viewers={viewers} />);
		expect([...people.matchAll(/data-name="([^"]+)"/g)].map((match) => match[1])).toEqual([
			"Misha",
			"Owner",
		]);
		expect(renderToStaticMarkup(<TypingLine viewers={viewers} />)).toContain(
			"Misha, Owner are typing…",
		);
		expect(renderToStaticMarkup(<TypingLine viewers={viewers.slice(0, 1)} />)).toContain(
			"Misha is typing…",
		);
		expect(render(<ChatPeople viewers={[]} />)).toBe("");
	});

	it("words the guest approval in the owner's language, keeping the option values", () => {
		const markup = renderToStaticMarkup(
			<ExtUiPrompt
				request={{
					id: "extui_1",
					sessionId: "s",
					kind: "select",
					title: "Allow bash for Misha's request?",
					options: ["once", "guest", "deny"],
					toolCallId: "c1",
					toolInput: { command: "ls ~/.ssh" },
					answerAccess: "admin",
					guestApproval: { guests: ["Misha"], tool: "bash" },
				}}
				onReply={() => {}}
			/>,
		);
		expect(markup).toContain('data-approval="guest"');
		expect(markup).toContain("Misha&#x27;s request wants to run bash");
		expect(
			[...markup.matchAll(/data-option="([^"]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]),
		).toEqual([
			["once", "Allow once"],
			["guest", "Allow for Misha in this chat"],
			["deny", "Deny"],
		]);
	});
});
