const { config } = require('./config');
const { ServiceUnavailableError } = require('./errors');

async function callService(url, options = {}) {
  const {
    method = 'GET',
    body = undefined,
    headers = {},
    timeoutMs = 5000,
    user = null,
    requestId = null,
  } = options;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const finalHeaders = {
    'x-internal-key': config.security.internalServiceKey,
    ...(requestId ? { 'x-request-id': requestId } : {}),
    ...(user?.id ? {
      'x-user-id': String(user.id),
      'x-user-email': user.email || '',
      'x-user-name': user.username || '',
      'x-user-role': user.role || 'user',
    } : {}),
    ...headers,
  };

  if (body !== undefined && !finalHeaders['Content-Type']) {
    finalHeaders['Content-Type'] = 'application/json';
  }

  try {
    const res = await fetch(url, {
      method,
      headers: finalHeaders,
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
      signal: controller.signal,
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_e) {
      json = { raw: text };
    }

    if (!res.ok) {
      const errMsg = json?.error?.message || json?.message || `Upstream HTTP ${res.status}`;
      const err = new ServiceUnavailableError(errMsg, { upstreamStatus: res.status, upstreamBody: json });
      err.statusCode = res.status >= 400 && res.status < 500 ? res.status : 503;
      throw err;
    }
    return json;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new ServiceUnavailableError(`Request to ${url} timed out after ${timeoutMs}ms`);
    }
    if (err.isOperational) throw err;
    throw new ServiceUnavailableError(`Failed to reach service: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { callService };
