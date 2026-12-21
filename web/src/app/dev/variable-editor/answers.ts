/** The made-up answers the specimen's saves can give, picked with `?answer=`. */
export const SPECIMEN_ANSWERS = ["saved", "stale", "conflict", "code-taken", "lost", "unconfirmed"] as const;
export type SpecimenAnswer = (typeof SPECIMEN_ANSWERS)[number];

export function specimenAnswer(value: unknown): SpecimenAnswer {
	return SPECIMEN_ANSWERS.find(candidate => candidate === value) ?? "saved";
}
