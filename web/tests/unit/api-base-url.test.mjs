import assert from "node:assert/strict";
import test from "node:test";

import { load } from "./support.mjs";

const existing = "https://existing-api.invalid";
const alias = "https://alias-api.invalid";

/** Run the address resolution against synthetic settings rather than the process environment. */
test("API addresses preserve the deployed key and accept the alias only as a fallback", async () => {
	const { resolveApiBaseUrl } = await load("lib/api/base-url.ts");

	assert.equal(resolveApiBaseUrl(existing, undefined), existing);
	assert.equal(resolveApiBaseUrl(undefined, alias), alias);
	assert.equal(resolveApiBaseUrl(existing, alias), existing);
	assert.equal(resolveApiBaseUrl(" \t ", ` ${alias} `), alias);
	assert.equal(resolveApiBaseUrl(undefined, ""), null);
});
