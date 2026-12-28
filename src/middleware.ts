import type { NextFunction, Request, RequestHandler, Response } from 'express';

import {
  getInputKeys,
  isSchema,
  parse,
  parseAsync,
  type ParseOptions,
  type Result,
  type Schema,
  type SchemaError,
} from './engine.ts';
import { ResponseValidationError, ValidationError } from './errors.ts';
import type {
  ResponseSchema,
  ValidatedHandler,
  ValidatedProps,
  ValidationConfigs,
  ValidationErrors,
  ValidationKey,
  ValidationOptions,
  ValidationProps,
  ValidationRequest,
} from './types.ts';

type Middleware<S extends ValidationProps> = (
  request: ValidationRequest<S>,
  response: Response,
  next: NextFunction,
) => void;

type AsyncMiddleware<S extends ValidationProps> = (
  request: ValidationRequest<S>,
  response: Response,
  next: NextFunction,
) => Promise<void>;

type Results = [key: ValidationKey, result: Result][];

const KEYS: readonly ValidationKey[] = [
  'headers',
  'params',
  'query',
  'body',
  'cookies',
  'signedCookies',
];

function getSchemas(props: ValidationProps): [ValidationKey, Schema][] {
  for (const key of Object.keys(props)) {
    if (!KEYS.includes(key as ValidationKey)) {
      throw new TypeError(`Cannot validate "${key}", which is not one of ${KEYS.join(', ')}`);
    }
  }
  const header = props.headers && getInputKeys(props.headers).find((key) => /[A-Z]/.test(key));
  if (header) {
    throw new TypeError(
      `Cannot validate the header "${header}", because Node.js converts the names to lowercase: use "${header.toLowerCase()}"`,
    );
  }
  return Object.entries(props).filter((entry): entry is [ValidationKey, Schema] => !!entry[1]);
}

/**
 * Separates the options of this library from the ones of the library of the schemas. It leaves out
 * the ones that are `undefined`, which would replace the global ones.
 */
function splitOptions(options: ValidationOptions = {}): [ValidationConfigs, ParseOptions] {
  const { throwErrors, overwriteRequest, ...others } = options;
  const parseOptions = Object.fromEntries(
    Object.entries(others).filter(([, value]) => value !== undefined),
  );
  const configs: ValidationConfigs = {};
  if (throwErrors !== undefined) configs.throwErrors = throwErrors;
  if (overwriteRequest !== undefined) configs.overwriteRequest = overwriteRequest;
  return [configs, parseOptions as ParseOptions];
}

function overwrite(request: ValidationRequest, key: ValidationKey, value: unknown): void {
  if (key === 'headers') {
    // The schema can remove the headers it does not know, which others need, such as `host`
    Object.assign(request.headers, value);
    return;
  }
  // Not an assignment, because `query` is a getter in Express 5
  Object.defineProperty(request, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Saves all the results, or throws before saving any of them. */
function applyResults(
  request: ValidationRequest,
  results: Results,
  configs: ValidationConfigs,
): void {
  const failures: ValidationErrors = {};
  for (const [key, result] of results) if (!result.success) failures[key] = result.error;
  const [first] = Object.entries(failures) as [ValidationKey, SchemaError][];
  if (first && configs.throwErrors) throw new ValidationError(first[0], first[1], failures);

  const errors: ValidationErrors = (request.validationErrors ??= {});
  const values: Partial<Record<ValidationKey, unknown>> = (request.validationValues ??= {});
  for (const [key, result] of results) {
    if (result.success) {
      delete errors[key];
      values[key] = result.data;
      if (configs.overwriteRequest) overwrite(request, key, result.data);
    } else {
      errors[key] = result.error;
      delete values[key];
    }
  }
}

/** Sets the default options of the middleware that come after it, in addition to the previous ones. */
export function expressZodValidations(
  options: ValidationOptions = {},
): Middleware<ValidationProps> {
  const [configs, parseOptions] = splitOptions(options);

  return (request, _, next) => {
    request.validationConfigs = { ...request.validationConfigs, ...configs, ...parseOptions };
    next();
  };
}

/** Combines the global options of the request with the ones of a single middleware. */
function resolveOptions(
  request: ValidationRequest,
  ownConfigs: ValidationConfigs,
  ownParseOptions: ParseOptions,
): [ValidationConfigs, ParseOptions] {
  const [globalConfigs, globalParseOptions] = splitOptions((request.validationConfigs ??= {}));
  return [
    { ...globalConfigs, ...ownConfigs },
    { ...globalParseOptions, ...ownParseOptions },
  ];
}

/** Validates the parts of a request. Use `validateAsync` if a schema is asynchronous. */
export function validate<S extends ValidationProps>(
  props: S,
  options?: ValidationOptions,
): Middleware<S> {
  const schemas = getSchemas(props);
  const [ownConfigs, ownParseOptions] = splitOptions(options);

  return (request, _, next) => {
    try {
      const [configs, parseOptions] = resolveOptions(request, ownConfigs, ownParseOptions);
      const results = schemas.map(([key, schema]): Results[number] => [
        key,
        parse(schema, request[key], parseOptions),
      ]);
      applyResults(request, results, configs);
    } catch (error) {
      next(error);
      return;
    }
    next();
  };
}

/** Validates the parts of a request, also with asynchronous schemas. */
export function validateAsync<S extends ValidationProps>(
  props: S,
  options?: ValidationOptions,
): AsyncMiddleware<S> {
  const schemas = getSchemas(props);
  const [ownConfigs, ownParseOptions] = splitOptions(options);

  return async (request, _, next) => {
    try {
      const [configs, parseOptions] = resolveOptions(request, ownConfigs, ownParseOptions);
      const results = await Promise.all(
        schemas.map(async ([key, schema]): Promise<Results[number]> => [
          key,
          await parseAsync(schema, request[key], parseOptions),
        ]),
      );
      applyResults(request, results, configs);
    } catch (error) {
      next(error);
      return;
    }
    next();
  };
}

const isSuccess = (status: number): boolean => status >= 200 && status <= 299;

/** Returns the function that finds the schema of a status, or `undefined` if it is not validated. */
function getSchemaFinder(schema: ResponseSchema): (status: number) => Schema | undefined {
  if (isSchema(schema)) return (status) => (isSuccess(status) ? schema : undefined);

  const schemas = new Map(Object.entries(schema).map(([key, value]) => [Number(key), value]));
  for (const status of schemas.keys()) {
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new TypeError('The keys of the response schemas must be statuses, such as 200');
    }
  }
  return (status) => {
    const found = schemas.get(status);
    if (!found && isSuccess(status)) {
      throw new Error(`The response has the status ${status}, which does not have a schema`);
    }
    return found;
  };
}

function watchResponse(
  responseSchema: ResponseSchema,
  options: ParseOptions | undefined,
  parseWith: (schema: Schema, body: unknown, options: ParseOptions) => Result | Promise<Result>,
): RequestHandler {
  const findSchema = getSchemaFinder(responseSchema);
  const [, ownParseOptions] = splitOptions(options);

  return (request, response, next) => {
    const [, globalParseOptions] = splitOptions((request as ValidationRequest).validationConfigs);
    const parseOptions = { ...globalParseOptions, ...ownParseOptions };
    const { json, jsonp } = response;
    let isPending = false;

    const validateBefore = (send: Response['json']) =>
      function validatedSend(this: Response, body: unknown): Response {
        const sendOnce = (value: unknown): Response => {
          response.json = json;
          response.jsonp = jsonp;
          return send.call(this, value);
        };
        // It keeps validating, because the handler can send again before an asynchronous error handler
        const sendResult = (result: Result): void => {
          if (result.success) sendOnce(result.data);
          else next(new ResponseValidationError(result.error));
        };
        const sendLater = async (promise: Promise<Result>, status: number): Promise<void> => {
          isPending = true;
          try {
            const result = await promise;
            isPending = false;
            // For example, the handler failed in the meantime
            if (response.headersSent) return;
            response.statusCode = status;
            sendResult(result);
          } catch (error) {
            isPending = false;
            if (!response.headersSent) next(error);
          }
        };

        let schema: Schema | undefined;
        let result: Result | Promise<Result> | undefined;
        try {
          schema = findSchema(response.statusCode);
          // Only the first response counts
          if (schema && !isPending) result = parseWith(schema, body, parseOptions);
        } catch (error) {
          next(error);
          return this;
        }
        if (!schema) return sendOnce(body);
        if (!result) return this;
        if (result instanceof Promise) void sendLater(result, response.statusCode);
        else sendResult(result);
        return this;
      };
    response.json = validateBefore(json);
    response.jsonp = validateBefore(jsonp);
    next();
  };
}

/**
 * Validates what the next handlers send with `response.json` or `response.jsonp`. It sends the result
 * of the schema, so it also removes the properties that the schema does not have. A single schema is
 * for every 2xx status. Use `validateResponseAsync` if a schema is asynchronous.
 *
 * @example
 *   app.use(validateResponse({ 200: user, 404: problem }));
 */
export function validateResponse(schema: ResponseSchema, options?: ParseOptions): RequestHandler {
  return watchResponse(schema, options, parse);
}

/**
 * Does the same as `validateResponse`, also with asynchronous schemas. The response is sent after
 * `response.json` returns.
 */
export function validateResponseAsync(
  schema: ResponseSchema,
  options?: ParseOptions,
): RequestHandler {
  return watchResponse(schema, options, parseAsync);
}

/**
 * Creates a handler that runs only if the request is valid. Its request has the values and the types
 * of the schemas. An invalid request, and an error of the handler, go to the error handler of Express.
 *
 * @example
 *   app.post(
 *     '/posts',
 *     validated({ body: post }, async (request, response) => {
 *       response.json(await createPost(request.body));
 *     }),
 *   );
 */
export function validated<const S extends ValidatedProps>(
  props: S,
  handler: ValidatedHandler<S>,
  options?: ParseOptions,
  // Express adds its own types to the ones of the path
  // oxlint-disable-next-line typescript/no-explicit-any
): RequestHandler<any, any, any, any> {
  const { response: responseSchema, ...requestProps } = props;
  const validateRequest = validateAsync(requestProps as ValidationProps, {
    ...options,
    throwErrors: true,
    overwriteRequest: true,
  });
  const watch = responseSchema && validateResponse(responseSchema, options);

  return async (request: Request, response, next) => {
    let isValid = false;
    let failure: unknown;
    await validateRequest(request as ValidationRequest, response, (error?: unknown) => {
      isValid = error === undefined;
      failure = error;
    });
    if (!isValid) {
      next(failure);
      return;
    }
    try {
      watch?.(request, response, (error?: unknown) => {
        if (error !== undefined) next(error);
      });
      await handler(request as never, response as never, next);
    } catch (error) {
      // Without an error, Express would run the next route
      next(error || new Error('The handler failed without an error'));
    }
  };
}
