import cookieParser from 'cookie-parser';
import express5, { type ErrorRequestHandler, type RequestHandler } from 'express';
// @ts-expect-error -- the types of Express 4 are not installed
import express4 from 'express-4';
import request from 'supertest';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import * as mini from 'zod/mini';

import {
  expressZodValidations,
  ResponseValidationError,
  toProblemDetails,
  validate,
  validateAsync,
  validateBody,
  validateCookies,
  validated,
  validateHeaders,
  validateParams,
  validateQuery,
  validateQueryAsync,
  validateResponse,
  ValidationError,
  validationErrorHandler,
  type ValidationRequest,
} from '../src/index.ts';

const page = z.object({ page: z.coerce.number().int() });
const post = z.object({ title: z.string().min(2) });

const sendState: RequestHandler = (req: ValidationRequest, res) => {
  res.json({
    values: req.validationValues,
    errors: Object.keys(req.validationErrors ?? {}),
    body: req.body,
    query: req.query,
    params: req.params,
  });
};

const sendError: ErrorRequestHandler = (error: Error & { status?: number }, _, res, __) => {
  res.status(error.status ?? 500).json({ name: error.name });
};

describe.each([
  ['4', express4 as unknown as typeof express5],
  ['5', express5],
])('Express %s', (_version, express) => {
  const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser('secret'));
    const errors: unknown[] = [];
    const saveError: ErrorRequestHandler = (error, _, __, next) => {
      errors.push(error);
      next(error);
    };
    /** The error handlers must be the last ones. */
    const finish = (...handlers: ErrorRequestHandler[]) => {
      app.use(saveError, ...handlers, sendError);
      return request(app);
    };
    return { app, errors, finish };
  };

  it('replaces every part with overwriteRequest', async () => {
    const { app, finish } = createApp();
    app.use(expressZodValidations({ overwriteRequest: true }));
    app.post(
      '/:id',
      validate({ params: z.object({ id: z.coerce.number() }), query: page, body: post }),
      validateHeaders(z.object({ 'x-count': z.coerce.number() })),
      (req, res) => {
        const headers = { count: req.headers['x-count'], type: req.headers['content-type'] };
        res.json({ body: req.body, query: req.query, params: req.params, headers });
      },
    );
    const { body } = await finish()
      .post('/7?page=2')
      .set('X-Count', '3')
      .send({ title: 'ab', isAdmin: true });
    expect(body).toEqual({
      body: { title: 'ab' },
      query: { page: 2 },
      params: { id: 7 },
      headers: { count: 3, type: 'application/json' },
    });
  });

  it('accepts its own options in each middleware', async () => {
    const { app, errors, finish } = createApp();
    app.use(expressZodValidations({ throwErrors: true }));
    app.get('/saved', validateQuery(page, { throwErrors: false }), sendState);
    app.get('/thrown', validateQuery(page), sendState);
    app.get('/overwritten', validateQueryAsync(page, { overwriteRequest: true }), sendState);
    const agent = finish();
    expect((await agent.get('/saved')).body).toMatchObject({ errors: ['query'], values: {} });
    expect((await agent.get('/thrown')).status).toBe(400);
    expect((await agent.get('/overwritten?page=2')).body.query).toEqual({ page: 2 });
    expect(errors).toHaveLength(1);
  });

  it('validates cookies', async () => {
    const { app, finish } = createApp();
    const theme = z.object({ theme: z.enum(['dark', 'light']) });
    app.get('/', validateCookies(theme), sendState);
    const agent = finish();
    expect((await agent.get('/').set('Cookie', 'theme=dark; other=1')).body.values).toEqual({
      cookies: { theme: 'dark' },
    });
    expect((await agent.get('/').set('Cookie', 'theme=red')).body.errors).toEqual(['cookies']);
  });

  it('supports Zod Mini', async () => {
    const { app, finish } = createApp();
    app.post('/', validateBody(mini.object({ title: mini.string() })), sendState);
    app.post('/async', validateAsync({ body: mini.object({ title: mini.string() }) }), sendState);
    const agent = finish();
    for (const path of ['/', '/async']) {
      expect((await agent.post(path).send({ title: 'a' })).body.values).toEqual({
        body: { title: 'a' },
      });
      expect((await agent.post(path).send({ title: 1 })).body.errors).toEqual(['body']);
    }
  });

  it('collects every error before failing', async () => {
    const { app, errors, finish } = createApp();
    app.post('/', validate({ query: page, body: post }, { throwErrors: true }), sendState);
    expect((await finish().post('/').send({ title: 'a' })).status).toBe(400);
    const [error] = errors as [ValidationError];
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.key).toBe('query');
    expect(Object.keys(error.errors)).toEqual(['query', 'body']);
  });

  it('answers with problem details', async () => {
    const { app, finish } = createApp();
    app.use(expressZodValidations({ throwErrors: true }));
    app.post('/', validate({ query: page, body: post }), sendState);
    app.get('/broken', () => {
      throw new Error('Broken');
    });
    app.get('/zod', () => {
      post.parse({});
    });
    app.get('/response', validateResponse(post), (_, res) => {
      res.json({});
    });
    const agent = finish(validationErrorHandler());
    const response = await agent.post('/').send({ title: 'a' });
    expect(response.status).toBe(400);
    expect(response.type).toBe('application/problem+json');
    expect(JSON.parse(response.text)).toEqual({
      type: 'about:blank',
      title: 'The request is not valid',
      status: 400,
      errors: [
        { in: 'query', pointer: '#/page', detail: expect.any(String), code: 'invalid_type' },
        { in: 'body', pointer: '#/title', detail: expect.any(String), code: 'too_small' },
      ],
    });
    // The bugs of the server are not errors of the request
    expect((await agent.get('/broken')).status).toBe(500);
    expect((await agent.get('/zod')).status).toBe(500);
    expect((await agent.get('/response')).status).toBe(500);
  });

  describe('validated', () => {
    it('runs the handler with valid and converted values', async () => {
      const { app, finish } = createApp();
      app.post(
        '/posts/:id',
        validated(
          { params: z.object({ id: z.coerce.number() }), query: page, body: post },
          (req, res) => {
            expectTypeOf(req.params).toEqualTypeOf<{ id: number }>();
            expectTypeOf(req.query).toEqualTypeOf<{ page: number }>();
            expectTypeOf(req.body).toEqualTypeOf<{ title: string }>();
            expectTypeOf(req.validationValues.body.title).toBeString();
            expectTypeOf(req.headers.host).toEqualTypeOf<string | undefined>();
            res.json([req.params, req.query, req.body, req.validationValues, req.get('x-a')]);
          },
        ),
      );
      const values = { params: { id: 1 }, query: { page: 2 }, body: { title: 'ab' } };
      const { body } = await finish()
        .post('/posts/1?page=2')
        .set('X-A', 'b')
        .send({ title: 'ab', isAdmin: true });
      expect(body).toEqual([values.params, values.query, values.body, values, 'b']);
    });

    it('never runs the handler with invalid values', async () => {
      const { app, errors, finish } = createApp();
      const handler = vi.fn<() => void>();
      app.use(expressZodValidations({ throwErrors: false }));
      app.post('/', validated({ body: post }, handler));
      const agent = finish();
      expect((await agent.post('/').send({})).status).toBe(400);
      expect((await agent.post('/')).status).toBe(400);
      expect(handler).not.toHaveBeenCalled();
      expect(errors).toHaveLength(2);
    });

    it('sends the errors of the handler to Express, once', async () => {
      const { app, errors, finish } = createApp();
      app.get(
        '/async',
        validated({}, async () => {
          await Promise.resolve();
          throw new Error('async');
        }),
      );
      app.get(
        '/sync',
        validated({}, () => {
          throw new Error('sync');
        }),
      );
      app.get(
        '/empty',
        validated({}, () => Promise.reject()),
        (_, res) => {
          res.json('The next handler');
        },
      );
      app.get(
        '/next',
        validated({}, (_req, _res, next) => next()),
        (_, res) => {
          res.json('The next handler');
        },
      );
      const agent = finish();
      expect((await agent.get('/async')).status).toBe(500);
      expect((await agent.get('/sync')).status).toBe(500);
      expect((await agent.get('/empty')).status).toBe(500);
      expect((await agent.get('/next')).body).toBe('The next handler');
      expect(errors).toHaveLength(3);
    });

    it('validates and types the response', async () => {
      const { app, errors, finish } = createApp();
      const user = z.object({ name: z.string() });
      app.get(
        '/:name',
        validated({ params: user, response: user }, (req, res) => {
          const secret = { name: req.params.name, password: 'x' };
          if (req.params.name === 'none') res.status(404).json({ error: 'Not found' } as never);
          else if (req.params.name === 'wrong') {
            // @ts-expect-error -- the name is a string
            res.json({ name: 1 });
          } else res.json(secret);
        }),
      );
      const agent = finish();
      expect((await agent.get('/ada')).body).toEqual({ name: 'ada' });
      expect((await agent.get('/none')).body).toEqual({ error: 'Not found' });
      const wrong = await agent.get('/wrong');
      expect([wrong.status, wrong.body]).toEqual([500, { name: 'ResponseValidationError' }]);
      expect(errors).toEqual([expect.any(ResponseValidationError)]);
    });
  });

  it('validates what is sent with send and json', async () => {
    const { app, finish } = createApp();
    app.use(validateResponse(post));
    app.get('/send', (_, res) => {
      res.send({ title: 'ab', secret: 1 });
    });
    app.get('/text', (_, res) => {
      res.send('text');
    });
    app.get('/created', (_, res) => {
      res.status(201).json({ title: 'ab', secret: 1 });
    });
    const agent = finish();
    expect((await agent.get('/send')).body).toEqual({ title: 'ab' });
    expect((await agent.get('/text')).text).toBe('text');
    expect((await agent.get('/created')).body).toEqual({ title: 'ab' });
  });

  it('keeps the requests separate', async () => {
    const { app, finish } = createApp();
    const slow = z.object({
      page: z.coerce.number().transform(async (value) => {
        await new Promise((resolve) => setTimeout(resolve, 10 - value));
        return value;
      }),
    });
    app.get('/', validateQueryAsync(slow, { overwriteRequest: true }), sendState);
    const agent = finish();
    const pages = Array.from({ length: 10 }, (_, index) => index);
    const responses = await Promise.all(pages.map((value) => agent.get(`/?page=${value}`)));
    expect(responses.map(({ body }) => body.query.page)).toEqual(pages);
  });

  it('sends an asynchronous schema in the wrong middleware to the error handler', async () => {
    const { app, errors, finish } = createApp();
    const schema = z.object({ a: z.string().refine(async () => true) });
    app.get('/', validateQuery(schema), sendState);
    expect((await finish().get('/?a=1')).status).toBe(500);
    expect(errors[0]).not.toBeInstanceOf(ValidationError);
  });
});

describe('errors', () => {
  it('are different from the ones of Zod', () => {
    const cause = post.safeParse({}).error as ZodError;
    const error = new ValidationError('body', cause);
    expect(error).toBeInstanceOf(ZodError);
    expect(error).toBeInstanceOf(Error);
    expect(error.stack).toContain('features.test');
    expect(error.flatten().fieldErrors).toHaveProperty('title');
    expect(cause).not.toBeInstanceOf(ValidationError);
    expect(new Error('Other')).not.toBeInstanceOf(ValidationError);
    expect(new ResponseValidationError(cause)).not.toBeInstanceOf(ValidationError);
  });

  it('have a JSON Pointer', () => {
    const { error } = z
      .object({ 'a/b~c d': z.array(z.object({ n: z.number() })) })
      .safeParse({ 'a/b~c d': [{ n: 1 }, {}] });
    const details = toProblemDetails({ body: error! }, { status: 422, title: 'No' });
    expect(details).toMatchObject({ status: 422, title: 'No' });
    expect(details.errors[0]!.pointer).toBe('#/a~1b~0c%20d/1/n');
  });

  it('refuse a part that does not exist', () => {
    expect(() => validate({ boby: post } as never)).toThrow('Cannot validate "boby"');
    expect(() => validateParams(undefined as never)).not.toThrow();
  });
});
