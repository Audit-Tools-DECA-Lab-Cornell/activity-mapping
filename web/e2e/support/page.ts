import { expect, type Locator, type Page, type Request } from "@playwright/test";

/**
 * What the library specs do to a page beyond clicking it: count the Server Actions it sends, lose one reply,
 * walk it with the keyboard, change its theme and check its width. Local stack only.
 */

export function words(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
}

export async function noSidewaysScroll(page: Page, what: string) {
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
		`${what} fits the width`
	).toBe(true);
}

export const focusInside = (dialog: Locator) => dialog.evaluate(element => element.contains(document.activeElement));

/** Presses Tab until `target` has focus, so the test proves the keyboard reaches it. */
export async function tabTo(page: Page, target: Locator, most = 30) {
	for (let step = 0; step < most; step += 1) {
		if (await target.evaluate(element => element === document.activeElement)) return;
		await page.keyboard.press("Tab");
	}
	await expect(target, "reached with Tab").toBeFocused();
}

/** Turns Dusk on or off the way the account menu does, then reloads so it applies before paint. */
export async function showTheme(page: Page, theme: "day" | "dusk") {
	await page.evaluate(choice => {
		try {
			localStorage.setItem("fm-theme", choice);
		} catch {
			// Storage refused: the attribute below still applies the theme for this load.
		}
		document.documentElement.setAttribute("data-theme", choice);
	}, theme);
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

export const isAction = (request: Request) =>
	request.method() === "POST" && request.headers()["next-action"] !== undefined;

/**
 * The Server Action calls the page sends from now on, counted as they leave the browser. `settled` waits until
 * each has its reply or failed (library-picker.spec.ts).
 */
export function watchActions(page: Page) {
	let sent = 0;
	let open = 0;
	page.on("request", request => {
		if (!isAction(request)) return;
		sent += 1;
		open += 1;
	});
	const done = (request: Request) => {
		if (isAction(request)) open -= 1;
	};
	page.on("requestfinished", done);
	page.on("requestfailed", done);
	return {
		sent: () => sent,
		settled: () => expect.poll(() => open, { message: "Server Actions still on their way" }).toBe(0)
	};
}

/**
 * The next Server Action's reply is lost after the server has it: the technique action-failures.spec.ts and
 * library-picker.spec.ts use (`route.fetch()`, then abort), for that one call only, so the library read the
 * dialog makes next is answered.
 */
export async function loseNextReply(page: Page) {
	let armed = true;
	await page.route("**/*", async route => {
		if (!armed || !isAction(route.request())) return route.continue();
		armed = false;
		await route.fetch();
		await route.abort("failed");
	});
}

/**
 * The next Server Action's reply waits, after the server has it, until the returned function is called: what a
 * slow connection does, so a test can act on the page meanwhile.
 */
export async function holdNextReply(page: Page): Promise<() => void> {
	let armed = true;
	let release = () => {};
	const released = new Promise<void>(resolve => {
		release = resolve;
	});
	await page.route("**/*", async route => {
		if (!armed || !isAction(route.request())) return route.continue();
		armed = false;
		const response = await route.fetch();
		await released;
		await route.fulfill({ response });
	});
	return release;
}

/** Waits until React has taken over a control the server rendered, so what is typed next is heard. */
export async function hydrated(control: Locator) {
	await expect
		.poll(() => control.evaluate(node => Object.keys(node).some(key => key.startsWith("__reactProps$"))), {
			message: "the page is interactive"
		})
		.toBe(true);
}
