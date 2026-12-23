import { ZodError, safeParse, safeParseAsync, type core } from 'zod';

/** A schema of Zod or Zod Mini. */
export type Schema = core.$ZodType;
export type Output<S> = S extends Schema ? core.output<S> : never;
export type Input<S> = S extends Schema ? core.input<S> : never;

export type SchemaError = ZodError;
export type ParseOptions = NonNullable<Parameters<typeof safeParseAsync>[2]>;

export type Result = { success: true; data: unknown } | { success: false; error: SchemaError };

/**
 * The base of the errors of the validation, which are also errors of Zod. It does not extend
 * `ZodError`, because every error of Zod would then be an instance of its subclasses.
 */
export const BaseError: new (error: SchemaError) => SchemaError = class extends Error {
  constructor(error: SchemaError) {
    super();
    ZodError.init(this as never, error.issues);
  }
} as never;

export function parse(schema: Schema, value: unknown, options?: ParseOptions): Result {
  return safeParse(schema, value, options);
}

export function parseAsync(
  schema: Schema,
  value: unknown,
  options?: ParseOptions,
): Promise<Result> {
  return safeParseAsync(schema, value, options);
}

export interface Issue {
  path: readonly PropertyKey[];
  message: string;
  code: string;
}

export const getIssues = (error: SchemaError): Issue[] =>
  error.issues.map(({ path, message, code }) => ({ path, message, code: code ?? 'custom' }));
