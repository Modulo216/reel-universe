import type { IncomingMessage, ServerResponse } from 'node:http'

export function httpError(message: string, statusCode: number) {
  return Object.assign(new Error(message), { statusCode })
}

export function errorStatus(error: unknown, fallback: number) {
  if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number') {
    return error.statusCode
  }
  return fallback
}

export function setSecurityHeaders(response: ServerResponse) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
}

export function sendJson(response: ServerResponse, statusCode: number, payload: object) {
  const body = JSON.stringify(payload)
  setSecurityHeaders(response)
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  response.end(body)
}

export async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  // Keep the socket open long enough to send a 413 if the body exceeds the limit.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes: Buffer = chunk
    size += bytes.length
    if (size > maxBytes) {
      request.resume()
      throw httpError('Request body is too large.', 413)
    }
    chunks.push(bytes)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    throw httpError('Request body must be valid JSON.', 400)
  }
}

export function verifyMutationRequest(request: IncomingMessage, csrfToken: string, refreshMessage: string) {
  if (request.headers['x-csrf-token'] !== csrfToken) throw httpError(refreshMessage, 403)
  const origin = request.headers.origin
  if (origin) {
    const parsed = URL.parse(origin)
    if (!parsed || parsed.host !== request.headers.host) throw httpError('Cross-origin requests are not allowed.', 403)
  }
}
