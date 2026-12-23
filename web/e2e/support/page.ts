import { expect, type Locator, type Page, type Request } from "@playwright/test";

/** What the library specs do to a page beyond clicking it: lose or hold a Server Action's reply. Local stack only. */

const isAction = (request: Request) => request.method() === "POST" && request.headers()["next-action"] !== undefined;

/**
 * The next Server Action's reply is lost after the server has it: the technique action-failures.spec.ts and
 * library-picker.spec.ts use (`route.fetch()`, then abort), for that one call only, so the read a page makes
 * next is answered.
 */
export async function loseNextReply(page: Page) {
	let armed = true;
	await page.route("**/*", async route => {
		if (!armed || !isAction(route.request())) return route.fallback();
		armed = false;
		await route.fetch();
		await route.abort("connectionreset");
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
		if (!armed || !isAction(route.request())) return route.fallback();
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
