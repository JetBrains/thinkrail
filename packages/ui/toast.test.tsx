import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToastProvider, ToastViewport } from "./toast";

test("the viewport sits at the top of a phone screen, upright or turned sideways, clear of the tab bar and the message box", () => {
	const markup = renderToStaticMarkup(
		<ToastProvider>
			<ToastViewport />
		</ToastProvider>,
	);
	const classes = (markup.match(/<ol[^>]*class="([^"]*)"/)?.[1] ?? "").split(" ");

	expect(classes).toContain("top-safe-area-top");
	expect(classes).toContain("[@media(min-width:640px)_and_(min-height:500px)]:bottom-0");
	expect(classes).not.toContain("sm:bottom-0");
	expect(classes).not.toContain("bottom-0");
});
