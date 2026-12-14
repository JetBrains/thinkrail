import { expect, test } from "bun:test";
import type { ScheduledSend } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { ScheduledCard } from "./ScheduledCard";

const NOW = new Date(2026, 11, 14, 10, 0).getTime();

const send = (patch: Partial<ScheduledSend>): ScheduledSend => ({
	id: "id",
	sessionId: "s",
	text: "run the nightly checks",
	sendAt: NOW + 25 * 60_000,
	createdAt: NOW,
	...patch,
});

const render = (scheduled: ScheduledSend[]) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<ScheduledCard
				scheduled={scheduled}
				now={NOW}
				onSendNow={() => {}}
				onEdit={() => {}}
				onRemove={() => {}}
			/>
		</TooltipProvider>,
	);

test("a pending send shows its time and countdown with every action enabled", () => {
	const html = render([send({})]);
	expect(html).toContain("in 25 minutes");
	expect(html).toContain("run the nightly checks");
	expect(html).not.toMatch(/data-testid="scheduled-item-[a-z-]+"[^>]*disabled=""/);
});

test("missed and failed sends say so; a send on its way locks its actions", () => {
	const html = render([
		send({ id: "a", failure: "missed" }),
		send({ id: "b", failure: "failed" }),
		send({ id: "c", sending: true }),
	]);
	expect(html).toContain('data-failure="missed"');
	expect(html).toContain("ThinkRail wasn&#x27;t running");
	expect(html).toContain("Couldn&#x27;t send at");
	expect(html).toContain("Sending…");
	const locked = html
		.match(/<button[^>]*data-testid="scheduled-item-[a-z-]+"[^>]*>/g)
		?.filter((tag) => /\sdisabled=""/.test(tag));
	expect(locked).toHaveLength(3);
});

test("an image-only send is labelled by its images", () => {
	expect(render([send({ text: "", imageCount: 2 })])).toContain("2 images");
});
