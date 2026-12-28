// The code of a project that uses the package: it checks the published types, and then it runs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import express, { type ErrorRequestHandler } from 'express';
import {
  expressZodValidations,
  validateBody,
  validated,
  validateResponse,
  ValidationError,
  validationErrorHandler,
  type ValidationRequest,
} from 'express-zod-validations';
import { z } from 'zod';

const body = z.object({ title: z.string() });
const params = z.object({ id: z.coerce.number() });
const post = z.object({ id: z.number(), title: z.string() });
const problem = z.object({ code: z.string() });

const app = express();
app.use(express.json());
app.use(expressZodValidations({ throwErrors: true, error: () => 'Not valid' }));

app.put(
  '/posts/:id',
  validated({ params, body, response: post }, async (request, response) => {
    const id: number = request.params.id;
    const title: string = request.body.title;
    // @ts-expect-error -- the id is a number
    const wrong: string = request.params.id;
    void wrong;
    if (id === 0) {
      // @ts-expect-error -- the title is missing
      response.json({ id });
      return;
    }
    response.json({ id, title });
  }),
);
app.get(
  '/posts/:id',
  validated({ params, response: { 200: post, 404: problem } }, (request, response) => {
    if (request.params.id === 1) response.json({ id: 1, title: 'a' });
    else if (request.params.id === 2) response.status(404).json({ code: 'not_found' });
    else {
      // @ts-expect-error -- the code is missing
      response.status(404).json({ id: 3 });
    }
  }),
);
app.post(
  '/posts',
  validateResponse(post),
  validateBody(body),
  (request: ValidationRequest<{ body: typeof body }>, response) => {
    response.json({ id: 1, title: request.validationValues?.body?.title });
  },
);
app.use(validationErrorHandler({ status: 422 }));
const sendError: ErrorRequestHandler = (error, _request, response, _next) => {
  assert(!(error instanceof ValidationError));
  response.status(500).json({ name: error.name });
};
app.use(sendError);

const server = app.listen(0);
await once(server, 'listening');
const url = `http://localhost:${(server.address() as AddressInfo).port}/posts`;
const send = async (method: string, path: string, value?: unknown) => {
  const response = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return [response.status, await response.json()];
};
try {
  assert.deepEqual(await send('PUT', '/1', { title: 'a' }), [200, { id: 1, title: 'a' }]);
  assert.equal((await send('PUT', '/0', { title: 'a' }))[0], 500);
  assert.equal((await send('PUT', '/1', {}))[0], 422);
  assert.deepEqual(await send('GET', '/1'), [200, { id: 1, title: 'a' }]);
  assert.deepEqual(await send('GET', '/2'), [404, { code: 'not_found' }]);
  assert.deepEqual(await send('GET', '/3'), [500, { name: 'ResponseValidationError' }]);
  assert.deepEqual(await send('POST', '', { title: 'b' }), [200, { id: 1, title: 'b' }]);
} finally {
  server.close();
}
