import type { NextFunction, Request, Response } from 'express';

import type { Input, Output, ParseOptions, Schema, SchemaError } from './engine.ts';

export interface ValidationConfigs {
  /** Whether to send an error to the error handler of Express, instead of saving it in the request. */
  throwErrors?: boolean;
  /** Whether to replace the values of the request with the validated ones. */
  overwriteRequest?: boolean;
}

/** The options of the validation, and the ones of the library of the schemas. */
export type ValidationOptions = ValidationConfigs & ParseOptions;

/** A part of the request. The cookies need `cookie-parser`. */
export type ValidationKey = 'headers' | 'params' | 'query' | 'body' | 'cookies' | 'signedCookies';

export type ValidationProps = { [Key in ValidationKey]?: Schema | undefined };
export type ValidationErrors = Partial<Record<ValidationKey, SchemaError>>;

/** The validated values, with the types of the schemas. */
export type ValidationValues<S extends ValidationProps = ValidationProps> = {
  [Key in keyof S]?: NonNullable<S[Key]> extends infer Known extends Schema
    ? Output<Known>
    : unknown;
};

export interface ValidationRequest<S extends ValidationProps = ValidationProps> extends Request {
  validationConfigs?: ValidationOptions;
  validationErrors?: ValidationErrors;
  validationValues?: ValidationValues<S>;
}

/** The schema of the responses with a 2xx status, or a schema for each status. */
export type ResponseSchema = Schema | { readonly [status: number]: Schema };

/** The schemas of `validated`, which can include the one of the response. */
export type ValidatedProps = ValidationProps & { response?: ResponseSchema | undefined };

type OutputOf<S, Key extends string, Default> =
  S extends Record<Key, infer Known extends Schema> ? Output<Known> : Default;

/** The request of a handler that runs only with valid values. */
export type ValidatedRequest<S extends ValidatedProps> = Omit<
  Request<
    OutputOf<S, 'params', Request['params']>,
    unknown,
    OutputOf<S, 'body', unknown>,
    OutputOf<S, 'query', Request['query']>
  >,
  'headers' | 'cookies' | 'signedCookies' | 'validationValues'
> & {
  headers: Request['headers'] & OutputOf<S, 'headers', unknown>;
  cookies: OutputOf<S, 'cookies', Request['cookies']>;
  signedCookies: OutputOf<S, 'signedCookies', Request['signedCookies']>;
  validationValues: {
    [Key in Exclude<keyof S, 'response'>]: OutputOf<S, Key & string, unknown>;
  };
};

/** The response of a handler, whose JSON must follow the schema. */
export type ValidatedResponse<S extends ValidatedProps> = S extends {
  response: infer Known extends Schema;
}
  ? Response<Input<Known>>
  : S extends { response: infer Known extends { readonly [status: number]: Schema } }
    ? ResponseByStatus<Known>
    : Response;

/** Its JSON must follow the schema of the status, which is 200 without `response.status`. */
type ResponseByStatus<S extends { readonly [status: number]: Schema }> = Omit<
  Response<S extends { 200: infer Known extends Schema } ? Input<Known> : never>,
  'status'
> & {
  status<Status extends keyof S & number>(status: Status): Response<Input<S[Status]>>;
  status(status: number): Response;
};

export type ValidatedHandler<S extends ValidatedProps> = (
  request: ValidatedRequest<S>,
  response: ValidatedResponse<S>,
  next: NextFunction,
) => unknown;
