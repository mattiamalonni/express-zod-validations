# express-zod-validations

[![npm](https://img.shields.io/npm/v/express-zod-validations)](https://www.npmjs.com/package/express-zod-validations)
[![CI](https://github.com/mattiamalonni/express-zod-validations/actions/workflows/ci.yml/badge.svg)](https://github.com/mattiamalonni/express-zod-validations/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/express-zod-validations)](LICENSE)

Validates the requests and the responses of [Express](https://expressjs.com) with [Zod](https://zod.dev), and gives their types to your handlers.

```ts
import express from 'express';
import { validated, validationErrorHandler } from 'express-zod-validations';
import { z } from 'zod';
const app = express();
app.use(express.json());

const params = z.object({ id: z.coerce.number() });
const body = z.object({ title: z.string().min(2) });

app.put(
  '/posts/:id',
  validated({ params, body }, async (request, response) => {
    request.params.id; // number
    request.body.title; // string
    response.json(await updatePost(request.params.id, request.body));
  }),
);

app.use(validationErrorHandler());
```

The handler runs only if the request is valid. Otherwise the client receives a 400, in the [standard format](https://www.rfc-editor.org/rfc/rfc9457) of the errors of an API:

```json
{
  "type": "about:blank",
  "title": "The request is not valid",
  "status": 400,
  "errors": [
    {
      "in": "body",
      "pointer": "#/title",
      "detail": "Too small: expected string to have >=2 characters",
      "code": "too_small"
    }
  ]
}
```

## Installation

```sh
npm install express-zod-validations express zod
```

It needs Express 4.17 or 5, Zod 4, also as Zod Mini, and Node.js 18 or later. It works with both `import` and `require`.

## `validated`

```ts
validated(schemas, handler, options?)
```

`schemas` can have `params`, `query`, `body`, `headers`, `cookies` and `signedCookies` (both kinds of cookies need [cookie-parser](https://github.com/expressjs/cookie-parser); signed cookies also need a secret), and [`response`](#responses).

- `request` has the values returned by the schemas, with their types. They are also in `request.validationValues`.
- The names in the schema of the `headers` must be lowercase, such as `x-api-key`, because Node.js converts them. Otherwise the app does not start.
- The schemas can be asynchronous.
- The errors of the handler go to the error handler of Express, also in Express 4 and if it is asynchronous.
- `options` are the ones of Zod, such as `error`.

## Middleware

Use `validate` when you cannot wrap the handler, for example to protect a whole router:

```ts
import { validate, validateHeaders, validateQuery } from 'express-zod-validations';

router.use(validateHeaders(headers, { throwErrors: true }));
router.get('/posts', validateQuery(query, { throwErrors: true }), listPosts);
router.put('/posts/:id', validate({ params, body }, { throwErrors: true }), updatePost);
```

There are `validateHeaders`, `validateParams`, `validateQuery`, `validateBody`, `validateCookies` and `validateSignedCookies`. If a schema is asynchronous, add `Async` to the name, such as `validateAsync` and `validateBodyAsync`.

### Options

| Option             | Default | Description                                                                                      |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------ |
| `throwErrors`      | `false` | Sends an error to the error handler of Express, and does not run the next handlers.              |
| `overwriteRequest` | `false` | Replaces the values of the request with the validated ones. The headers are added to the others. |

> [!IMPORTANT]
> Without `throwErrors`, the next handler runs **also if the request is not valid**, and it must check `request.validationErrors`.

Set them once for all the middleware that comes later:

```ts
import { expressZodValidations } from 'express-zod-validations';

app.use(expressZodValidations({ throwErrors: true, overwriteRequest: true }));
```

The same argument accepts the options of Zod. If you use it again, for example in a router, it changes only the options that you give.

> [!WARNING]
> If a request goes on after a router that uses it, the options of the router apply to the next routes too. To turn off `throwErrors` only for some routes, give the option to their middleware.

### Without `throwErrors`

```ts
import { validateBody, type ValidationRequest } from 'express-zod-validations';

app.post(
  '/posts',
  validateBody(body),
  (request: ValidationRequest<{ body: typeof body }>, response) => {
    if (request.validationErrors?.body) {
      response.status(400).render('form', { error: request.validationErrors.body });
      return;
    }
    const post = request.validationValues?.body; // { title: string } | undefined
  },
);
```

`validationErrors` has the errors of Zod, and `validationValues` has only the values that are valid.

## Responses

A `response` schema makes sure that you never send something that you did not mean to, such as a password. It removes the properties that it does not have, and gives its type to `response.json`:

```ts
const user = z.object({ id: z.number(), name: z.string() });

app.get(
  '/users/:id',
  validated({ params, response: user }, async (request, response) => {
    response.json(await findUser(request.params.id)); // sends only id and name
  }),
);
```

It is about the responses with a 2xx status, sent with `response.json`, `response.jsonp`, or `response.send` and an object. If one is not valid, Express receives a `ResponseValidationError` with the status 500, because the bug is in the server. `validateResponse(schema)` does the same as a middleware. If the schema is asynchronous, use `validateResponseAsync(schema)`, because `validated` does not accept it as `response`.

To validate also the other statuses, use a schema for each one:

```ts
app.get(
  '/users/:id',
  validated({ params, response: { 200: user, 404: problem } }, async (request, response) => {
    const found = await findUser(request.params.id);
    if (found) response.json(found);
    else response.status(404).json({ code: 'user_not_found' });
  }),
);
```

A 2xx status without a schema is an error, and the other ones without a schema are not validated.

- Your error handler must answer with a status that is not 2xx and does not have a schema, or its response is validated too.
- The schema receives the object that you send, before `toJSON`. If a model of your ORM needs it, send `model.toJSON()`.

## Errors

`validationErrorHandler()` answers to the requests that are not valid, and leaves every other error to the next error handler. You can choose another status or title:

```ts
app.use(validationErrorHandler({ status: 422, title: 'Check your data' }));
```

For another format, write your own error handler:

```ts
import { ValidationError } from 'express-zod-validations';

app.use((error, request, response, next) => {
  if (!(error instanceof ValidationError)) return next(error);
  response.status(error.status).json({ message: 'Check your data', errors: error.errors });
});
```

| Property | Description                                                       |
| -------- | ----------------------------------------------------------------- |
| `errors` | The errors of Zod for each part of the request that is not valid. |
| `key`    | The first of those parts. `issues` is about this one.             |
| `status` | `400`, which Express uses without an error handler.               |

It is also a `ZodError`. `toProblemDetails(error)`, or `toProblemDetails(request.validationErrors)`, returns the standard format without sending it.

## Development

```sh
npm install
npm run check # formatting, lint, types and tests
npm run build
```

Publishing a GitHub release whose tag is the version in `package.json` publishes the package to npm.

## License

[MIT](LICENSE)
