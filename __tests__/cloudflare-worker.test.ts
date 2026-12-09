import worker from '../src/cloudflare-worker'

const TOKEN = 'test-token-that-is-at-least-32-chars'

const env = {
  LINEAR_API_KEY: 'lin_api_key',
  WORDPRESS_REST_API_URL: 'https://wp.example.com',
  WORDPRESS_AUTH_USER: 'user',
  WORDPRESS_AUTH_PASSWORD: 'pass',
  MCP_AUTH_TOKEN: TOKEN,
  USER_EMAIL: 'user@example.com',
}

interface RequestOptions {
  method?: string
  path?: string
  auth?: string | null
  contentType?: string | null
  rawBody?: string
}

function makeRequest(
  body: unknown = {},
  options: RequestOptions = {}
): Request {
  const method = options.method ?? 'POST'
  const headers: Record<string, string> = {}
  if (options.contentType !== null) {
    headers['content-type'] = options.contentType ?? 'application/json'
  }
  if (options.auth !== null) {
    headers.authorization = options.auth ?? `Bearer ${TOKEN}`
  }

  return new Request(`https://worker.example.com${options.path ?? '/mcp'}`, {
    method,
    headers,
    body:
      method === 'GET'
        ? undefined
        : options.rawBody ?? JSON.stringify(body),
  })
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>
}

describe('Cloudflare Worker MCP handler', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('request validation', () => {
    it('rejects non-POST methods', async () => {
      const response = await worker.fetch(
        makeRequest({}, { method: 'GET' }),
        env
      )
      expect(response.status).toBe(405)
    })

    it('rejects paths other than /mcp', async () => {
      const response = await worker.fetch(
        makeRequest({}, { path: '/other' }),
        env
      )
      expect(response.status).toBe(404)
    })

    it('rejects a missing MCP auth token configuration', async () => {
      const response = await worker.fetch(makeRequest(), {
        ...env,
        MCP_AUTH_TOKEN: '',
      })
      expect(response.status).toBe(500)
      expect(await readJson(response)).toMatchObject({
        error: { message: 'Server misconfigured' },
      })
    })

    it('rejects a too-short MCP auth token configuration', async () => {
      const response = await worker.fetch(makeRequest(), {
        ...env,
        MCP_AUTH_TOKEN: 'short',
      })
      expect(response.status).toBe(500)
    })

    it('rejects requests without an Authorization header', async () => {
      const response = await worker.fetch(
        makeRequest({}, { auth: null }),
        env
      )
      expect(response.status).toBe(401)
      expect(await readJson(response)).toMatchObject({
        error: { message: 'Unauthorized' },
      })
    })

    it('rejects requests with the wrong token', async () => {
      const response = await worker.fetch(
        makeRequest({}, { auth: 'Bearer wrong-token' }),
        env
      )
      expect(response.status).toBe(401)
    })

    it('rejects a non-JSON content type', async () => {
      const response = await worker.fetch(
        makeRequest({}, { contentType: 'text/plain' }),
        env
      )
      expect(response.status).toBe(400)
    })

    it('rejects a body without jsonrpc 2.0', async () => {
      const response = await worker.fetch(makeRequest({ method: 'x' }), env)
      expect(response.status).toBe(400)
      expect(await readJson(response)).toMatchObject({
        error: { code: -32600, message: 'Invalid Request: jsonrpc must be 2.0' },
      })
    })

    it('rejects a body without a method', async () => {
      const response = await worker.fetch(makeRequest({ jsonrpc: '2.0' }), env)
      expect(response.status).toBe(400)
      expect(await readJson(response)).toMatchObject({
        error: { code: -32600, message: 'Invalid Request: method is required' },
      })
    })
  })

  describe('MCP methods', () => {
    it('lists the available tools', async () => {
      const response = await worker.fetch(
        makeRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        env
      )

      expect(response.status).toBe(200)
      const payload = await readJson(response)
      const result = payload.result as { tools: Array<{ name: string }> }
      expect(result.tools).toHaveLength(8)
      expect(result.tools.map((tool) => tool.name)).toContain(
        'search_linear_issues'
      )
      expect(payload.id).toBe(1)
    })

    it('returns an error for an unknown tool', async () => {
      const response = await worker.fetch(
        makeRequest({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'nope', arguments: {} },
        }),
        env
      )

      expect(response.status).toBe(200)
      expect(await readJson(response)).toMatchObject({
        id: 2,
        error: { code: -32601, message: 'Tool not found: nope' },
      })
    })

    it('executes a tool and returns text content', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              teams: {
                nodes: [
                  {
                    id: 'team-1',
                    name: 'Web',
                    key: 'WEB',
                    description: 'Web team',
                    issueCount: 3,
                  },
                ],
              },
            },
          }),
          { status: 200 }
        )
      )

      const response = await worker.fetch(
        makeRequest({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_linear_teams', arguments: {} },
        }),
        env
      )

      expect(response.status).toBe(200)
      const payload = await readJson(response)
      const result = payload.result as {
        content: Array<{ type: string; text: string }>
      }
      expect(result.content[0].type).toBe('text')
      expect(result.content[0].text).toContain('Web team')
      expect(payload.id).toBe(3)
    })

    it('rejects an unknown MCP method', async () => {
      const response = await worker.fetch(
        makeRequest({ jsonrpc: '2.0', id: 4, method: 'resources/list' }),
        env
      )

      expect(await readJson(response)).toMatchObject({
        id: 4,
        error: { code: -32601, message: 'Method not found: resources/list' },
      })
    })
  })

  describe('error handling', () => {
    it('returns an internal error and echoes the request id when a tool throws', async () => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('linear down'))

      const response = await worker.fetch(
        makeRequest({
          jsonrpc: '2.0',
          id: 'req-7',
          method: 'tools/call',
          params: { name: 'get_linear_teams', arguments: {} },
        }),
        env
      )

      expect(response.status).toBe(200)
      expect(await readJson(response)).toMatchObject({
        id: 'req-7',
        error: {
          code: -32603,
          message: 'Internal error',
          data: { error: 'Failed to query Linear: linear down' },
        },
      })
    })

    it('returns an internal error with a null id for malformed JSON bodies', async () => {
      const response = await worker.fetch(
        makeRequest({}, { rawBody: '{not-json' }),
        env
      )

      expect(response.status).toBe(200)
      expect(await readJson(response)).toMatchObject({
        id: null,
        error: { code: -32603, message: 'Internal error' },
      })
    })

    it('reports the environment in error details', async () => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('boom'))

      const response = await worker.fetch(
        makeRequest({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'get_linear_teams', arguments: {} },
        }),
        { ...env, ENVIRONMENT: 'staging' }
      )

      const payload = await readJson(response)
      const error = payload.error as { data: { environment: string } }
      expect(error.data.environment).toBe('staging')
    })
  })
})
