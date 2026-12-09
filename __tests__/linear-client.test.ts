import { LinearClient } from '../src/linear/client'
import { AppErrorImpl, type Env } from '../src/types/index'

const env: Env = {
  LINEAR_API_KEY: 'lin_api_key',
  WORDPRESS_REST_API_URL: 'https://wp.example.com',
  WORDPRESS_AUTH_USER: 'user',
  WORDPRESS_AUTH_PASSWORD: 'pass',
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('LinearClient', () => {
  let fetchMock: jest.SpyInstance

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('constructor', () => {
    it('throws when LINEAR_API_KEY is missing', () => {
      expect(() => new LinearClient({ ...env, LINEAR_API_KEY: '' })).toThrow(
        'LINEAR_API_KEY is not configured'
      )
    })

    it('trims the API key', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true } }))
      const client = new LinearClient({ ...env, LINEAR_API_KEY: '  key  ' })

      await client.query('Op', 'query { ok }')

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect((init.headers as Record<string, string>).authorization).toBe('key')
    })
  })

  describe('query', () => {
    it('posts the GraphQL operation and returns data', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ data: { value: 42 } }))
      const client = new LinearClient(env)

      const result = await client.query<{ value: number }>(
        'GetValue',
        'query { value }',
        { id: 'abc' }
      )

      expect(result).toEqual({ value: 42 })
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('https://api.linear.app/graphql')
      expect(init.method).toBe('POST')
      const body = JSON.parse(String(init.body))
      expect(body).toEqual({
        query: 'query { value }',
        variables: { id: 'abc' },
        operationName: 'GetValue',
      })
    })

    it('defaults variables to an empty object', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ data: {} }))
      const client = new LinearClient(env)

      await client.query('Op', 'query { x }')

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body)).variables).toEqual({})
    })

    it('normalizes a bearer-prefixed API key', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ data: {} }))
      const client = new LinearClient({ ...env, LINEAR_API_KEY: 'bearer abc' })

      await client.query('Op', 'query { x }')

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect((init.headers as Record<string, string>).authorization).toBe(
        'Bearer abc'
      )
    })

    it('throws a retryable error on 5xx responses', async () => {
      fetchMock.mockResolvedValue(jsonResponse({}, 500))
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toMatchObject({
        message: 'Linear returned 500',
        statusCode: 500,
        retryable: true,
      })
    })

    it('throws a non-retryable error on 4xx responses', async () => {
      fetchMock.mockResolvedValue(jsonResponse({}, 400))
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toMatchObject({
        statusCode: 400,
        retryable: false,
      })
    })

    it('surfaces the first GraphQL error', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ errors: [{ message: 'Field not found' }] })
      )
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toThrow(
        'Field not found'
      )
    })

    it('throws when no data is returned', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ data: null }))
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toThrow(
        'Linear returned no data'
      )
    })

    it('wraps network failures', async () => {
      fetchMock.mockRejectedValue(new Error('socket closed'))
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toThrow(
        'Failed to query Linear: socket closed'
      )
    })

    it('wraps non-Error failures', async () => {
      fetchMock.mockRejectedValue('nope')
      const client = new LinearClient(env)

      await expect(client.query('Op', 'query { x }')).rejects.toThrow(
        'Failed to query Linear: nope'
      )
    })
  })

  describe('getIssue', () => {
    it('maps the GraphQL issue into a LinearIssue', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          data: {
            issue: {
              id: 'issue-1',
              identifier: 'LIN-1',
              title: 'Fix it',
              description: 'Details',
              state: { name: 'In Progress' },
              priority: 2,
              url: 'https://linear.app/issue/LIN-1',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-02T00:00:00Z',
              team: { id: 'team-1' },
              assignee: { id: 'user-1' },
            },
          },
        })
      )
      const client = new LinearClient(env)

      const issue = await client.getIssue('issue-1')

      expect(issue).toEqual({
        id: 'issue-1',
        identifier: 'LIN-1',
        title: 'Fix it',
        description: 'Details',
        status: 'In Progress',
        priority: 2,
        url: 'https://linear.app/issue/LIN-1',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-02T00:00:00Z',
        teamId: 'team-1',
        assigneeId: 'user-1',
      })
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body)).variables).toEqual({ id: 'issue-1' })
    })

    it('omits the assignee when there is none', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          data: {
            issue: {
              id: 'issue-1',
              identifier: 'LIN-1',
              title: 'Fix it',
              state: { name: 'Todo' },
              priority: 0,
              url: 'https://linear.app/issue/LIN-1',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-02T00:00:00Z',
              team: { id: 'team-1' },
            },
          },
        })
      )
      const client = new LinearClient(env)

      const issue = await client.getIssue('issue-1')

      expect(issue.assigneeId).toBeUndefined()
      expect(issue.description).toBeUndefined()
    })
  })

  describe('searchIssues', () => {
    const node = {
      id: 'issue-1',
      identifier: 'LIN-1',
      title: 'Search hit',
      description: 'desc',
      state: { name: 'Done' },
      priority: 1,
      url: 'https://linear.app/issue/LIN-1',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
      team: { id: 'team-1' },
      assignee: { id: 'user-1' },
    }

    it('maps results and sends the search filter', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ data: { issues: { nodes: [node] } } })
      )
      const client = new LinearClient(env)

      const issues = await client.searchIssues('login')

      expect(issues).toHaveLength(1)
      expect(issues[0]).toMatchObject({
        id: 'issue-1',
        status: 'Done',
        teamId: 'team-1',
        assigneeId: 'user-1',
      })
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body)).variables).toEqual({
        filter: { searchableContent: { containsIgnoreCase: 'login' } },
        first: 50,
      })
    })

    it('adds a team filter when a team id is given', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ data: { issues: { nodes: [] } } })
      )
      const client = new LinearClient(env)

      await client.searchIssues('login', 'team-9')

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body)).variables.filter).toEqual({
        searchableContent: { containsIgnoreCase: 'login' },
        team: { id: { eq: 'team-9' } },
      })
    })
  })

  describe('getTeams', () => {
    it('maps teams', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          data: {
            teams: {
              nodes: [
                {
                  id: 'team-1',
                  name: 'Web',
                  key: 'WEB',
                  description: 'Web team',
                  issueCount: 7,
                },
              ],
            },
          },
        })
      )
      const client = new LinearClient(env)

      const teams = await client.getTeams()

      expect(teams).toEqual([
        {
          id: 'team-1',
          name: 'Web',
          key: 'WEB',
          description: 'Web team',
          issueCount: 7,
        },
      ])
    })
  })

  describe('createIssue', () => {
    it('sends the input and maps the created issue', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          data: {
            issueCreate: {
              issue: {
                id: 'issue-2',
                identifier: 'LIN-2',
                title: 'New issue',
                description: 'desc',
                state: { name: 'Backlog' },
                priority: 3,
                url: 'https://linear.app/issue/LIN-2',
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-02T00:00:00Z',
                team: { id: 'team-1' },
                assignee: { id: 'user-1' },
              },
            },
          },
        })
      )
      const client = new LinearClient(env)

      const issue = await client.createIssue('team-1', 'New issue', 'desc', 3)

      expect(issue).toMatchObject({
        id: 'issue-2',
        identifier: 'LIN-2',
        status: 'Backlog',
        priority: 3,
      })
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body)).variables).toEqual({
        input: {
          teamId: 'team-1',
          title: 'New issue',
          description: 'desc',
          priority: 3,
        },
      })
    })
  })

  it('exposes errors through AppErrorImpl', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 503))
    const client = new LinearClient(env)

    await expect(client.query('Op', 'query { x }')).rejects.toBeInstanceOf(
      AppErrorImpl
    )
  })
})
