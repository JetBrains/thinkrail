import {
	type Browser,
	type BrowserContext,
	type BrowserContextOptions,
	expect,
	type Page,
} from "@playwright/test";
import type { AccessRole, AccessScope } from "@thinkrail/contracts";
import { ANONYMOUS_STORAGE_STATE } from "./owner";
import { E2eWire } from "./wire";

export interface Guest {
	readonly page: Page;
	/** Closes the guest's browser and removes the person from the host. */
	leave(): Promise<void>;
}

export interface GuestOptions
	extends Pick<BrowserContextOptions, "viewport" | "hasTouch" | "isMobile"> {
	/** Shares only this chat, workspace or project, instead of giving a host role. */
	readonly scope?: AccessScope;
	/** The app route the link leads to. */
	readonly to?: string;
	/** Runs before the page loads anything. */
	readonly onPage?: (page: Page) => void;
}

/** Joins the host as a new person in a browser of their own, through an invite that needs no approval. */
export async function joinAsGuest(
	browser: Browser,
	port: number,
	role: AccessRole,
	name: string,
	{ scope, to, onPage, ...contextOptions }: GuestOptions = {},
): Promise<Guest> {
	const wire = await E2eWire.connect(port);
	const invite = await wire.request("access.invite", {
		role,
		name,
		requireApproval: false,
		...(scope ? { scope } : {}),
	});
	const { linkFingerprint } = await wire.request("access.state", {});
	const context: BrowserContext = await browser.newContext({
		...contextOptions,
		storageState: ANONYMOUS_STORAGE_STATE,
		baseURL: `http://localhost:${port}`,
	});
	const page = await context.newPage();
	onPage?.(page);
	const leave = async () => {
		await context.close();
		const { people } = await wire.request("access.state", {});
		for (const person of people) {
			if (person.name === name) await wire.request("access.removePerson", { personId: person.id });
		}
		wire.close();
	};
	try {
		const link = new URLSearchParams({ k: invite.token, fp: linkFingerprint ?? "" });
		if (to) link.set("to", to);
		await page.goto(`/join#${link}`);
		await page.getByTestId("access-person-name").fill(name);
		await page.getByTestId("access-device-name").fill(`${name}'s laptop`);
		await page.getByTestId("access-submit").click();
		const connected = page.locator('[data-testid="connection-status"][data-status="connected"]');
		await expect(connected.or(page.getByTestId("mobile-shell")).first()).toBeVisible({
			timeout: 20_000,
		});
	} catch (error) {
		await leave();
		throw error;
	}
	return { page, leave };
}
