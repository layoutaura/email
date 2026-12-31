/**
 * LayoutAura Embeddable Mailbox UI (<la-email>) v1.0.0
 * Zero dependencies • Shadow DOM • Sandboxed <iframe sandbox=""> reader
 * Permanent CDN: https://cdn.jsdelivr.net/gh/layoutaura/email@main/la-email.js
 *
 * Security:
 *  - NEVER accepts raw IMAP/SMTP passwords in HTML attributes.
 *  - Uses short-lived session-token (from POST /api/mailbox/session) or HttpOnly cookie on layoutaura.com.
 *  - Unconfigured folder routes automatically use single-use 60s cryptographic handshake (POST /api/mailbox/handshake).
 */
(function () {
  if (customElements.get('la-email')) return;

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const FOLDERS = [
    ['inbox', 'Inbox', '📥'],
    ['starred', 'Starred', '⭐'],
    ['sent', 'Sent', '📤'],
    ['drafts', 'Drafts', '📝'],
    ['trash', 'Trash', '🗑️'],
  ];

  class LaEmail extends HTMLElement {
    static get observedAttributes() {
      return [
        'client-id', 'session-token', 'page', 'routes', 'back-url',
        'theme', 'accent', 'bg-color', 'text-color', 'radius',
        'show-branding', 'api-base', 'hosted-mode',
      ];
    }

    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._page = 'inbox';
      this._items = [];
      this._selected = null;
      this._loading = false;
      this._error = '';
      this._query = '';
      this._pageNum = 1;
      this._hasMore = false;
      this._composing = false;
      this._emailAddr = '';
      this._replyTo = '';
      this._replySubj = '';
      this._notice = '';
    }

    get _apiBase() { return (this.getAttribute('api-base') || 'https://layoutaura.com/api').replace(/\/$/, ''); }
    get _token() { return (this.getAttribute('session-token') || '').trim(); }
    get _theme() { return (this.getAttribute('theme') || 'light').toLowerCase() === 'dark' ? 'dark' : 'light'; }
    get _accent() { return this.getAttribute('accent') || '#09090b'; }
    get _bg() { return this.getAttribute('bg-color') || (this._theme === 'dark' ? '#09090b' : '#ffffff'); }
    get _fg() { return this.getAttribute('text-color') || (this._theme === 'dark' ? '#f8fafc' : '#09090b'); }
    get _radius() { return this.getAttribute('radius') || '20px'; }
    get _backUrl() { return (this.getAttribute('back-url') || '').trim(); }
    get _showBranding() { return !['false', '0', 'off', 'no'].includes(String(this.getAttribute('show-branding') ?? 'true').toLowerCase()); }
    get _hostedMode() { return ['true', '1', 'yes'].includes(String(this.getAttribute('hosted-mode') ?? 'false').toLowerCase()); }
    get _routes() {
      try {
        const raw = this.getAttribute('routes');
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    }

    connectedCallback() {
      const p = (this.getAttribute('page') || 'inbox').toLowerCase();
      this._page = p === 'compose' ? 'inbox' : p;
      this._composing = p === 'compose';
      this.render();
      this.loadList(1, false);
    }

    attributeChangedCallback(name, oldVal, newVal) {
      if (oldVal === newVal || !this.isConnected) return;
      if (name === 'page') {
        const p = (newVal || 'inbox').toLowerCase();
        this._page = p === 'compose' ? 'inbox' : p;
        this._composing = p === 'compose';
        this._selected = null;
        this.loadList(1, false);
        return;
      }
      this.render();
    }

    _headers() {
      const h = { 'Content-Type': 'application/json' };
      if (this._token) h['X-Mailbox-Session'] = this._token;
      return h;
    }

    async _navigateFolder(targetPage) {
      const routes = this._routes || {};
      if (routes[targetPage]) {
        window.location.href = routes[targetPage];
        return;
      }
      // On external sites (no hosted-mode), seamlessly hand off to LayoutAura hosted page via 60s single-use handshake
      const onLaHost = location.hostname === 'layoutaura.com' || location.hostname.endsWith('.layoutaura.com');
      if (!onLaHost && !this._hostedMode && this.getAttribute('prefer-hosted') !== 'false' && this._token && targetPage !== this._page) {
        try {
          this._notice = 'Opening secure hosted page...';
          this.render();
          const res = await fetch(`${this._apiBase}/mailbox/handshake`, {
            method: 'POST',
            headers: this._headers(),
            credentials: 'include',
            body: JSON.stringify({ page: targetPage, back_url: location.href }),
          });
          const data = await res.json();
          if (res.ok && data.redirect_url) {
            window.location.href = data.redirect_url;
            return;
          }
        } catch (_) {}
      }
      this._composing = targetPage === 'compose';
      if (targetPage !== 'compose') {
        this._page = targetPage;
        this._selected = null;
        this._notice = '';
        await this.loadList(1, false);
      } else {
        this._replyTo = '';
        this._replySubj = '';
        this.render();
      }
    }

    async loadList(pageNum = 1, append = false) {
      this._loading = true;
      this._error = '';
      this.render();
      try {
        const params = new URLSearchParams({
          folder: this._page,
          page: String(pageNum),
          limit: '25',
        });
        if (this._query) params.set('q', this._query);
        const res = await fetch(`${this._apiBase}/mailbox/messages?${params.toString()}`, {
          headers: this._headers(),
          credentials: 'include',
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          this._error = data.error || `Failed to load mailbox (HTTP ${res.status})`;
          return;
        }
        this._emailAddr = data.email || '';
        this._pageNum = pageNum;
        this._hasMore = Boolean(data.has_more);
        this._items = append ? [...this._items, ...(data.items || [])] : (data.items || []);
      } catch (e) {
        this._error = e.message || 'Network error loading mailbox.';
      } finally {
        this._loading = false;
        this.render();
      }
    }

    async openMessage(uid) {
      this._composing = false;
      this._error = '';
      try {
        const params = new URLSearchParams({ folder: this._page, uid: String(uid) });
        const res = await fetch(`${this._apiBase}/mailbox/message?${params.toString()}`, {
          headers: this._headers(),
          credentials: 'include',
          cache: 'no-store',
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          this._selected = data.message;
          this._items = this._items.map((it) => (it.uid === uid ? { ...it, seen: true } : it));
        } else {
          this._error = data.error || 'Could not load message.';
        }
      } catch (e) {
        this._error = e.message || 'Failed to open message.';
      }
      this.render();
    }

    async runAction(uid, action, extra = {}) {
      try {
        const res = await fetch(`${this._apiBase}/mailbox/action`, {
          method: 'POST',
          headers: this._headers(),
          credentials: 'include',
          body: JSON.stringify({ folder: this._page, uid, action, ...extra }),
        });
        if (!res.ok) return;
        if (action === 'move' || action === 'delete') {
          this._items = this._items.filter((i) => i.uid !== uid);
          if (this._selected && this._selected.uid === uid) this._selected = null;
        } else if (action === 'star' || action === 'unstar') {
          const flagged = action === 'star';
          this._items = this._items.map((i) => (i.uid === uid ? { ...i, flagged } : i));
          if (this._selected && this._selected.uid === uid) this._selected = { ...this._selected, flagged };
        } else if (action === 'mark_unread') {
          this._items = this._items.map((i) => (i.uid === uid ? { ...i, seen: false } : i));
        }
        this.render();
      } catch (_) {}
    }

    async sendEmail(to, subject, text) {
      this._notice = 'Sending...';
      this._error = '';
      this.render();
      try {
        const res = await fetch(`${this._apiBase}/mailbox/send`, {
          method: 'POST',
          headers: this._headers(),
          credentials: 'include',
          body: JSON.stringify({
            to,
            subject,
            text,
            in_reply_to: (this._selected && this._selected.message_id) || '',
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          this._error = data.error || 'Send failed.';
          this._notice = '';
        } else {
          this._notice = 'Email sent!';
          this._composing = false;
        }
      } catch (e) {
        this._error = e.message || 'Send failed.';
        this._notice = '';
      }
      this.render();
    }

    render() {
      const dark = this._theme === 'dark';
      const border = dark ? 'rgba(255,255,255,0.12)' : 'rgba(9,9,11,0.1)';
      const surface = dark ? 'rgba(255,255,255,0.06)' : 'rgba(9,9,11,0.035)';
      const muted = dark ? '#a1a1aa' : '#71717a';

      const navHtml = FOLDERS.map(([id, lbl, ico]) => `
        <button type="button" class="nav-btn ${this._page === id && !this._composing ? 'on' : ''}" data-folder="${id}">
          <span>${ico}</span><span>${lbl}</span>
        </button>
      `).join('');

      const listHtml = this._loading && this._items.length === 0
        ? `<div class="empty">Loading messages...</div>`
        : this._items.length === 0
        ? `<div class="empty">${this._error ? esc(this._error) : 'No messages in this folder.'}</div>`
        : this._items.map((it) => `
          <div class="row ${this._selected && this._selected.uid === it.uid ? 'sel' : ''} ${it.seen ? '' : 'unread'}" data-uid="${it.uid}">
            <div class="row-top">
              <span class="from">${esc(it.from || 'Unknown')}</span>
              <button type="button" class="star-btn" data-star="${it.uid}" data-flagged="${it.flagged ? '1' : '0'}" title="Star">${it.flagged ? '★' : '☆'}</button>
            </div>
            <div class="subj">${esc(it.subject || '(No subject)')}</div>
            <div class="dt">${esc(it.date || '')}</div>
          </div>
        `).join('');

      const readerHtml = this._composing
        ? `<form class="compose" id="composeForm">
             <h3>${this._replyTo ? 'Reply' : 'Compose New Email'}</h3>
             <input name="to" type="email" required placeholder="recipient@example.com" value="${esc(this._replyTo)}" />
             <input name="subject" type="text" required placeholder="Subject" value="${esc(this._replySubj)}" />
             <textarea name="body" rows="10" required placeholder="Write your message..."></textarea>
             <div class="compose-actions">
               <button type="submit" class="primary">Send Email →</button>
               <button type="button" class="ghost" id="cancelCompose">Cancel</button>
             </div>
           </form>`
        : this._selected
        ? `<div class="reader">
             <div class="reader-head">
               <div>
                 <div class="r-subj">${esc(this._selected.subject)}</div>
                 <div class="r-meta">From: <b>${esc(this._selected.from)}</b> • ${esc(this._selected.date)}</div>
               </div>
               <div class="r-btns">
                 <button type="button" class="ghost" id="replyBtn">Reply</button>
                 <button type="button" class="ghost" id="unreadBtn">Mark Unread</button>
                 <button type="button" class="ghost danger" id="trashBtn">${this._page === 'trash' ? 'Delete' : 'Trash'}</button>
               </div>
             </div>
             <iframe class="mail-frame" sandbox="" referrerpolicy="no-referrer" srcdoc="${esc(this._selected.html || `<pre style="font-family:sans-serif;white-space:pre-wrap;">${esc(this._selected.text || '')}</pre>`)}"></iframe>
           </div>`
        : `<div class="empty">Select an email to read, or click <b>+ Compose</b>.</div>`;

      this.shadowRoot.innerHTML = `
        <style>
          *, *::before, *::after { box-sizing: border-box; }
          :host { display: block; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: ${esc(this._fg)}; }
          .shell { background: ${esc(this._bg)}; border: 1px solid ${border}; border-radius: ${esc(this._radius)}; overflow: hidden; display: flex; flex-direction: column; min-height: 540px; box-shadow: 0 12px 36px rgba(0,0,0,0.08); }
          .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px; border-bottom: 1px solid ${border}; }
          .brand { font-size: 13px; font-weight: 800; display: flex; align-items: center; gap: 8px; }
          .search { flex: 1; max-width: 320px; display: flex; gap: 6px; }
          .search input { width: 100%; padding: 7px 11px; border-radius: 10px; border: 1px solid ${border}; background: ${surface}; color: inherit; font-size: 12px; }
          .primary { background: ${esc(this._accent)}; color: #fff; border: 0; border-radius: 10px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer; }
          .ghost { background: transparent; border: 1px solid ${border}; color: inherit; border-radius: 9px; padding: 6px 10px; font-size: 11px; font-weight: 600; cursor: pointer; }
          .danger { color: #e11d48; }
          .grid { flex: 1; display: grid; grid-template-columns: 165px 285px 1fr; min-height: 460px; }
          @media (max-width: 900px) { .grid { grid-template-columns: 1fr; } .list { max-height: 280px; } }
          .nav { border-right: 1px solid ${border}; padding: 10px; display: flex; flex-direction: column; gap: 4px; background: ${surface}; }
          .nav-btn { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; border: 0; border-radius: 10px; background: transparent; color: inherit; font-size: 12px; font-weight: 600; cursor: pointer; text-align: left; }
          .nav-btn.on { background: ${esc(this._accent)}; color: #fff; }
          .list { border-right: 1px solid ${border}; overflow-y: auto; max-height: 540px; }
          .row { padding: 11px 13px; border-bottom: 1px solid ${border}; cursor: pointer; }
          .row.sel { background: ${surface}; }
          .row.unread .subj { font-weight: 800; }
          .row-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
          .from { font-size: 11.5px; color: ${muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .subj { font-size: 12.5px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .dt { font-size: 10px; color: ${muted}; margin-top: 3px; }
          .star-btn { border: 0; background: transparent; cursor: pointer; font-size: 13px; color: #f59e0b; padding: 0; }
          .reader { display: flex; flex-direction: column; height: 100%; }
          .reader-head { padding: 14px 16px; border-bottom: 1px solid ${border}; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
          .r-subj { font-size: 15px; font-weight: 800; }
          .r-meta { font-size: 11px; color: ${muted}; margin-top: 3px; }
          .r-btns { display: flex; flex-wrap: wrap; gap: 6px; }
          .mail-frame { flex: 1; width: 100%; min-height: 360px; border: 0; background: #fff; }
          .compose { padding: 18px; display: flex; flex-direction: column; gap: 10px; }
          .compose h3 { margin: 0 0 4px; font-size: 15px; }
          .compose input, .compose textarea { width: 100%; padding: 9px 11px; border-radius: 10px; border: 1px solid ${border}; background: ${surface}; color: inherit; font-family: inherit; font-size: 12.5px; }
          .compose-actions { display: flex; gap: 8px; }
          .empty { padding: 36px 20px; text-align: center; font-size: 12.5px; color: ${muted}; }
          .notice { padding: 7px 14px; font-size: 11.5px; background: #ecfdf5; color: #065f46; border-bottom: 1px solid ${border}; }
          .err { padding: 7px 14px; font-size: 11.5px; background: #fef2f2; color: #991b1b; border-bottom: 1px solid ${border}; }
          .foot { padding: 8px 14px; border-top: 1px solid ${border}; font-size: 10.5px; color: ${muted}; display: flex; justify-content: space-between; }
          .foot a { color: inherit; font-weight: 700; text-decoration: none; }
        </style>
        <div class="shell">
          <div class="top">
            <div class="brand">
              ${this._backUrl ? `<a class="ghost" style="text-decoration:none;" href="${esc(this._backUrl)}">← Back</a>` : ''}
              <span>✉️ ${esc(this._emailAddr || 'Mailbox')}</span>
            </div>
            <form class="search" id="searchForm">
              <input name="q" placeholder="Search mail..." value="${esc(this._query)}" />
              <button type="submit" class="ghost">Search</button>
            </form>
            <button type="button" class="primary" id="composeBtn">+ Compose</button>
          </div>
          ${this._notice ? `<div class="notice">${esc(this._notice)}</div>` : ''}
          ${this._error ? `<div class="err">${esc(this._error)}</div>` : ''}
          <div class="grid">
            <div class="nav">${navHtml}</div>
            <div class="list">
              ${listHtml}
              ${this._hasMore ? `<div style="padding:10px;"><button type="button" class="ghost" style="width:100%;" id="loadMoreBtn">Load more</button></div>` : ''}
            </div>
            <div>${readerHtml}</div>
          </div>
          ${this._showBranding ? `<div class="foot"><span>Sandboxed &amp; Encrypted</span><a href="https://layoutaura.com" target="_blank" rel="noopener">Powered by LayoutAura</a></div>` : ''}
        </div>
      `;

      this.shadowRoot.querySelectorAll('[data-folder]').forEach((b) =>
        b.addEventListener('click', () => this._navigateFolder(b.dataset.folder))
      );
      this.shadowRoot.getElementById('composeBtn')?.addEventListener('click', () => this._navigateFolder('compose'));
      this.shadowRoot.getElementById('cancelCompose')?.addEventListener('click', () => { this._composing = false; this.render(); });
      this.shadowRoot.getElementById('searchForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        this._query = e.target.q.value.trim();
        this.loadList(1, false);
      });
      this.shadowRoot.getElementById('loadMoreBtn')?.addEventListener('click', () => this.loadList(this._pageNum + 1, true));
      this.shadowRoot.querySelectorAll('.row[data-uid]').forEach((row) =>
        row.addEventListener('click', (e) => {
          if (e.target.closest('.star-btn')) return;
          this.openMessage(Number(row.dataset.uid));
        })
      );
      this.shadowRoot.querySelectorAll('.star-btn').forEach((sb) =>
        sb.addEventListener('click', (e) => {
          e.stopPropagation();
          this.runAction(Number(sb.dataset.star), sb.dataset.flagged === '1' ? 'unstar' : 'star');
        })
      );
      this.shadowRoot.getElementById('replyBtn')?.addEventListener('click', () => {
        if (!this._selected) return;
        const m = String(this._selected.from || '').match(/<([^>]+)>/);
        this._replyTo = m ? m[1] : this._selected.from;
        this._replySubj = /^re:/i.test(this._selected.subject) ? this._selected.subject : `Re: ${this._selected.subject}`;
        this._composing = true;
        this.render();
      });
      this.shadowRoot.getElementById('unreadBtn')?.addEventListener('click', () => this._selected && this.runAction(this._selected.uid, 'mark_unread'));
      this.shadowRoot.getElementById('trashBtn')?.addEventListener('click', () => {
        if (!this._selected) return;
        if (this._page === 'trash') this.runAction(this._selected.uid, 'delete');
        else this.runAction(this._selected.uid, 'move', { destination: 'trash' });
      });
      this.shadowRoot.getElementById('composeForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        this.sendEmail(e.target.to.value.trim(), e.target.subject.value.trim(), e.target.body.value);
      });
    }
  }

  customElements.define('la-email', LaEmail);
})();
