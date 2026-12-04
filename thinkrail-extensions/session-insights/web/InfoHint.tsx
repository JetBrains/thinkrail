import { RiInformationLine } from "@remixicon/react";
import { IconButton } from "@thinkrail/ui/button";

/** A view's rules or method, kept out of its body: an ⓘ whose tooltip and accessible name hold the text. */
export function InfoHint({ text, testId }: { text: string; testId: string }) {
	return <IconButton icon={RiInformationLine} size="s" label={text} data-testid={testId} />;
}
