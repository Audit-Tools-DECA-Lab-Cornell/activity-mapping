const WEB_HOST = "activity-mapping.vercel.app";

/** Public web destinations shown by the collector, without an HTTPS prefix in visible copy. */
export const WEB_ADDRESSES = {
	privacy: `${WEB_HOST}/privacy`,
	account: `${WEB_HOST}/account`,
	deleteData: `${WEB_HOST}/privacy/delete-data`,
} as const;
