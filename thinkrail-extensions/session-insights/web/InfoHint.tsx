import { RiInformationLine } from "@remixicon/react";
import { IconButton } from "@thinkrail/extension-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/extension-sdk/ui/popover";

/** A view's rules or method, kept out of its body: an ⓘ that names it and opens it on a click or a tap. */
export function InfoHint({ text, testId }: { text: string; testId: string }) {
	return (
		<Popover>
			<PopoverTrigger asChild>
				<IconButton
					icon={RiInformationLine}
					size="s"
					label={text}
					data-testid={testId}
					aria-haspopup="dialog"
				/>
			</PopoverTrigger>
			<PopoverContent
				data-testid={`${testId}-text`}
				className="max-w-[min(26rem,var(--radix-popover-content-available-width))] px-8 py-6 tr-text-metadata text-text-default"
			>
				{text}
			</PopoverContent>
		</Popover>
	);
}
