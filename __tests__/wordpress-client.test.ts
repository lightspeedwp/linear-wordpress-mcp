import { WordPressClient } from '../src/wordpress/client'
import type { Env } from '../src/types/index'

const env: Env = {
  LINEAR_API_KEY: 'lin_api_key',
  WORDPRESS_REST_API_URL: 'https://wp.example.com/',
  WORDPRESS_AUTH_USER: 'user',
  WORDPRESS_AUTH_PASSWORD: 'pass',
}

const rawPost = {
  id: 12,
  title: { rendered: 'Hello' },
  content: { rendered: '<p>Body</p>' },
  excerpt: { rendered: 'Summary' },
  status: 'publish',
  date: '2026-01-01T00:00:00',
  modified: '2026-01-02T00:00:00',
  author: 3,
  link: 'https://wp.example.com/hello',
  type: 'post',
}

function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers },
  })
}

describe('WordPressClient', () => {
  let fetchMock: jest.SpyInstance

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('constructor', () => {
    it('requires a REST API URL', () => {
      expect(
        () => new WordPressClient({ ...env, WORDPRESS_REST_API_URL: '' })
      ).toThrow('WORDPRESS_REST_API_URL is not configured')
    })

    it('requires authentication credentials', () => {
      expect(
        () => new WordPressClient({ ...env, WORDPRESS_AUTH_USER: '' })
      ).toThrow('WordPress authentication credentials are not configured')
      expect(
        () => new WordPressClient({ ...env, WORDPRESS_AUTH_PASSWORD: '' })
      ).toThrow('WordPress authentication credentials are not configured')
    })

    it('normalizes the base URL and sends basic auth', async () => {
      fetchMock.mockResolvedValue(jsonResponse(rawPost))
      const client = new WordPressClient(env)

      await client.getPost(12)

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('https://wp.example.com/wp-json/wp/v2/posts/12')
      expect((init.headers as Record<string, string>).authorization).toBe(
        `Basic ${Buffer.from('user:pass').toString('base64')}`
      )
    })
  })

  describe('getPost', () => {
    it('maps a WordPress post', async () => {
      fetchMock.mockResolvedValue(jsonResponse(rawPost))
      const client = new WordPressClient(env)

      const post = await client.getPost(12)

      expect(post).toEqual({
        id: 12,
        title: 'Hello',
        content: '<p>Body</p>',
        status: 'publish',
        date: '2026-01-01T00:00:00',
        modified: '2026-01-02T00:00:00',
        author: 3,
        excerpt: 'Summary',
        link: 'https://wp.example.com/hello',
        type: 'post',
      })
    })

    it('throws when WordPress returns an error payload with HTTP 200', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ code: 'rest_post_invalid_id', message: 'Invalid post ID' })
      )
      const client = new WordPressClient(env)

      await expect(client.getPost(999)).rejects.toMatchObject({
        message: 'Post not found: Invalid post ID',
        statusCode: 404,
      })
    })

    it('falls back to a generic message in the error payload', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ code: 'rest_error' }))
      const client = new WordPressClient(env)

      await expect(client.getPost(1)).rejects.toThrow(
        'Post not found: Unknown error'
      )
    })
  })

  describe('listPosts', () => {
    it('maps posts and reads the total header', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse([rawPost], { headers: { 'x-wp-total': '42' } })
      )
      const client = new WordPressClient(env)

      const result = await client.listPosts(2, 5, 'hello world')

      expect(result.total).toBe(42)
      expect(result.posts).toHaveLength(1)
      expect(result.posts[0].title).toBe('Hello')
      const [url] = fetchMock.mock.calls[0] as [string]
      expect(url).toBe(
        'https://wp.example.com/wp-json/wp/v2/posts?page=2&per_page=5&search=hello%20world'
      )
    })

    it('defaults the total to zero when the header is absent', async () => {
      fetchMock.mockResolvedValue(jsonResponse([]))
      const client = new WordPressClient(env)

      const result = await client.listPosts()

      expect(result).toEqual({ posts: [], total: 0 })
    })
  })

  describe('searchPosts', () => {
    it('encodes the query and maps posts', async () => {
      fetchMock.mockResolvedValue(jsonResponse([rawPost]))
      const client = new WordPressClient(env)

      const posts = await client.searchPosts('a&b')

      expect(posts).toHaveLength(1)
      const [url] = fetchMock.mock.calls[0] as [string]
      expect(url).toBe(
        'https://wp.example.com/wp-json/wp/v2/posts?search=a%26b&per_page=100'
      )
    })
  })

  describe('createPost', () => {
    it('posts the new post payload', async () => {
      fetchMock.mockResolvedValue(jsonResponse(rawPost))
      const client = new WordPressClient(env)

      await client.createPost('Hello', '<p>Body</p>', 'publish', 'Summary')

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('https://wp.example.com/wp-json/wp/v2/posts')
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toEqual({
        title: 'Hello',
        content: '<p>Body</p>',
        status: 'publish',
        excerpt: 'Summary',
      })
    })

    it('defaults to draft with an empty excerpt', async () => {
      fetchMock.mockResolvedValue(jsonResponse(rawPost))
      const client = new WordPressClient(env)

      await client.createPost('Hello', '<p>Body</p>')

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(JSON.parse(String(init.body))).toMatchObject({
        status: 'draft',
        excerpt: '',
      })
    })
  })

  describe('updatePost', () => {
    it('posts the updates to the post endpoint', async () => {
      fetchMock.mockResolvedValue(jsonResponse(rawPost))
      const client = new WordPressClient(env)

      await client.updatePost(12, { title: 'New title', status: 'draft' })

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('https://wp.example.com/wp-json/wp/v2/posts/12')
      expect(JSON.parse(String(init.body))).toEqual({
        title: 'New title',
        status: 'draft',
      })
    })
  })

  describe('meta', () => {
    it('reads post meta', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ _linear_issue_link: 'x' }))
      const client = new WordPressClient(env)

      await expect(client.getPostMeta(12)).resolves.toEqual({
        _linear_issue_link: 'x',
      })
      const [url] = fetchMock.mock.calls[0] as [string]
      expect(url).toBe('https://wp.example.com/wp-json/wp/v2/posts/12/meta')
    })

    it('writes post meta', async () => {
      fetchMock.mockResolvedValue(jsonResponse({}))
      const client = new WordPressClient(env)

      await client.updatePostMeta(12, 'key', { nested: true })

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toEqual({
        key: 'key',
        value: { nested: true },
      })
    })
  })

  describe('errors', () => {
    it('throws with the response status and body', async () => {
      fetchMock.mockResolvedValue(
        new Response('forbidden', { status: 403 })
      )
      const client = new WordPressClient(env)

      await expect(client.getPost(1)).rejects.toMatchObject({
        message: 'WordPress returned 403: forbidden',
        statusCode: 403,
      })
    })
  })
})
