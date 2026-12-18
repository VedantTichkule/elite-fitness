(function (window) {
  const API_BASE = '/api/v1';

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatINR(amount) {
    const num = Number(amount || 0);
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function getToken() {
    return localStorage.getItem('ef_token');
  }

  function setSession({ token, user, profile, membership }) {
    if (token) localStorage.setItem('ef_token', token);
    if (user) localStorage.setItem('user', JSON.stringify(user));
    if (profile) localStorage.setItem('ef_profile', JSON.stringify(profile));
    if (membership !== undefined) localStorage.setItem('ef_membership', JSON.stringify(membership));
  }

  function clearSession() {
    localStorage.removeItem('ef_token');
    localStorage.removeItem('user');
    localStorage.removeItem('ef_profile');
    localStorage.removeItem('ef_membership');
  }

  function getCachedUser() {
    try {
      const raw = localStorage.getItem('user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function apiFetch(path, options = {}) {
    const url = path.startsWith('http') || path.startsWith('/api/') || path === '/health'
      ? path
      : `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;

    const token = getToken();
    const headers = {
      ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    };

    const res = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
      body: options.body && typeof options.body !== 'string' && !(options.body instanceof FormData)
        ? JSON.stringify(options.body)
        : options.body,
    });

    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!res.ok) {
      const baseMsg = data?.error?.message || data?.error || data?.message || `Request failed (${res.status})`;
      const detailList = Array.isArray(data?.error?.details)
        ? data.error.details.map((d) => `${d.field}: ${d.message}`).join('; ')
        : '';
      const msg = detailList ? `${baseMsg} (${detailList})` : baseMsg;
      const err = new Error(msg);
      err.status = res.status;
      err.details = data?.error?.details || null;
      throw err;
    }
    return data;
  }

  async function syncSession() {
    try {
      const res = await apiFetch('/auth/session');
      if (res.loggedIn && res.user) {
        setSession({ user: res.user, profile: res.profile, membership: res.membership });
        return res;
      }
      clearSession();
      return { loggedIn: false, user: null };
    } catch {
      return { loggedIn: Boolean(getCachedUser()), user: getCachedUser() };
    }
  }

  async function logout() {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // ignore network error on logout
    }
    clearSession();
    window.location.href = '/login.html';
  }

  function getCart() {
    try {
      const raw = JSON.parse(localStorage.getItem('cart') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem('cart', JSON.stringify(cart));
    window.dispatchEvent(new CustomEvent('ef:cart-updated', { detail: { cart } }));
  }

  function showToast(message, isError = false) {
    let container = document.getElementById('ef-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'ef-toast-container';
      container.className = 'ef-toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `ef-toast ${isError ? 'error' : ''}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3800);
  }

  window.EliteAPI = {
    escapeHtml,
    formatINR,
    apiFetch,
    syncSession,
    setSession,
    clearSession,
    getCachedUser,
    getToken,
    logout,
    getCart,
    saveCart,
    showToast,
  };
})(window);
