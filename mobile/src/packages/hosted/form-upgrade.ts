import {
  FORM_SCHEMA_VERSION,
  type FormDefinition,
  formDefinitionSchema,
  parseServedDefinition,
  questionSchema,
  UnknownSchemaVersionError,
  validateFormDefinition,
} from "../../forms/definition";

/** Only known, installed layouts may move forward. Check the raw definition before parsing
 * so an extension key ignored by the old reader never acquires meaning.
 */
export function cachedForm(
  schemaVersion: number | undefined,
  definition: Record<string, unknown>,
): FormDefinition {
  if (schemaVersion === FORM_SCHEMA_VERSION)
    return parseServedDefinition(schemaVersion, definition);
  if (schemaVersion !== undefined && schemaVersion !== 1 && schemaVersion !== 2)
    throw new UnknownSchemaVersionError(schemaVersion);
  const extensions = new Set(
    schemaVersion === 2
      ? ["librarySource"]
      : ["numberMode", "valueSource", "dateTime", "columnNaming", "role", "librarySource"],
  );
  const hasExtension = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(hasExtension);
    if (typeof value !== "object" || value === null) return false;
    return Object.entries(value).some(([key, child]) => extensions.has(key) || hasExtension(child));
  };
  if (hasExtension(definition)) throw new UnknownSchemaVersionError(schemaVersion);
  const known = formDefinitionSchema
    .strict()
    .extend({ questions: questionSchema.strict().array().min(1) })
    .safeParse(definition);
  if (!known.success || validateFormDefinition(known.data).length > 0)
    throw new UnknownSchemaVersionError(schemaVersion);
  return known.data;
}
