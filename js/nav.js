(function (window) {
  const NAV_LINKS = [
    { href: '/index.html', label: 'Home' },
    { href: '/dashboard.html', label: 'Dashboard' },
    { href: '/ai-coach.html', label: 'AI Coach' },
    { href: '/workouts.html', label: 'Workouts' },
    { href: '/nutrition.html', label: 'Nutrition' },
    { href: '/store.html', label: 'Store' },
    { href: '/memberships.html', label: 'Memberships' },
    { href: '/exercise.html', label: 'Exercises' },
  ];

  function getCartCount() {
    if (!window.EliteAPI) return 0;
    return window.EliteAPI.getCart().reduce((s, item) => s + Number(item.quantity || 1), 0);
  }

  async function renderShell() {
    const headerHost = document.getElementById('ef-header');
    const footerHost = document.getElementById('ef-footer');
    const currentPath = window.location.pathname;
    const session = window.EliteAPI ? await window.EliteAPI.syncSession() : { loggedIn: false };
    const user = session.user;

    if (headerHost) {
      const linksHtml = NAV_LINKS.map((l) => {
        const active = currentPath.endsWith(l.href) || (currentPath === '/' && l.href === '/index.html');
        return `<a href="${l.href}" class="${active ? 'active' : ''}">${l.label}</a>`;
      }).join('');

      const adminLink = user?.role === 'admin'
        ? `<a href="/admin.html" class="${currentPath.endsWith('/admin.html') ? 'active' : ''}">Admin</a>`
        : '';

      headerHost.innerHTML = `
        <header class="ef-navbar">
          <div class="ef-nav-inner">
            <a href="/index.html" class="ef-brand">
              <img src="/stock/images.jpg" alt="EliteFitness Logo">
              <div>ELITE<span>FITNESS</span></div>
            </a>

            <button class="ef-menu-toggle" id="ef-menu-toggle" aria-label="Toggle Menu">Menu</button>

            <nav class="ef-nav-links" id="ef-nav-links">
              ${linksHtml}
              ${adminLink}
            </nav>

            <div class="ef-nav-actions">
              <a href="/checkout.html" class="ef-icon-btn" title="Cart & Checkout">
                Cart <span class="ef-badge-count" id="ef-cart-count">${getCartCount()}</span>
              </a>
              ${user ? `
                <a href="/orders.html" class="ef-icon-btn" title="Order History">Orders</a>
                <a href="/dashboard.html" class="ef-icon-btn" style="border-color: var(--accent-border);">
                  <img id="user-avatar" src="${window.generateAvatarUrl ? window.generateAvatarUrl(user.username) : '/stock/user.png'}" alt="Avatar" style="width:22px;height:22px;border-radius:50%;">
                  <span>${window.EliteAPI.escapeHtml(user.username)}</span>
                </a>
                <button id="ef-logout-btn" class="btn btn-danger btn-sm">Logout</button>
              ` : `
                <a href="/login.html" class="btn btn-outline btn-sm">Login</a>
                <a href="/form.html" class="btn btn-primary btn-sm">Join Free</a>
              `}
            </div>
          </div>
        </header>
      `;

      document.getElementById('ef-menu-toggle')?.addEventListener('click', () => {
        document.getElementById('ef-nav-links')?.classList.toggle('open');
      });

      document.getElementById('ef-logout-btn')?.addEventListener('click', () => {
        window.EliteAPI.logout();
      });

      window.addEventListener('ef:cart-updated', () => {
        const el = document.getElementById('ef-cart-count');
        if (el) el.textContent = String(getCartCount());
      });
    }

    if (footerHost) {
      footerHost.innerHTML = `
        <footer class="ef-footer">
          <div class="ef-footer-inner">
            <div>
              <strong style="color: var(--accent);">EliteFitness AI Ecosystem</strong> — Microservices Platform (:5000 Gateway • :5001 Auth • :5002 Store/Pay • :5003 AI)
              <div style="margin-top: 0.35rem;">
                <a href="/schedule.html">Schedules</a> ·
                <a href="/precautions.html">Safety Precautions</a> ·
                <a href="/prosAnsCons.html">Training Guide</a> ·
                <a href="/review.html">Submit Review</a> ·
                <a href="/api-docs.html">API Docs</a>
              </div>
            </div>
            <div class="ef-social">
              <img src="/stock/insta logo.png" alt="Instagram">
              <img src="/stock/facebook.png" alt="Facebook">
              <img src="/stock/youtube.png" alt="YouTube">
            </div>
          </div>
        </footer>
      `;
    }
  }

  document.addEventListener('DOMContentLoaded', renderShell);
  window.EliteNav = { renderShell };
})(window);
