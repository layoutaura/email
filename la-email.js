/**
 * LayoutAura Embeddable Mailbox UI (<la-email>) v2.0.1
 * Instant optimistic UI • In-memory message cache • Scroll preservation
 * Sandboxed <iframe sandbox="" referrerpolicy="no-referrer"> HTML reader
 * Permanent CDN: https://cdn.jsdelivr.net/gh/layoutaura/email@main/la-email.js
 *
 * Security v2.0.0:
 *  - Safe HTML entity escaping (including &#39;)
 *  - Strict isSafeUrl() blocking javascript:/data:/vbscript: on back-url, routes & brand-logo
 *  - AbortController race-condition guards on loadList() & openMessage()
 *  - Automatic reload on dynamic session-token refresh
 *  - X-Client-Id header forwarding + auto-dismissing toast notices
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

  const isSafeUrl = (u) => /^(https?:\/\/|\/(?!\/))/i.test(String(u ?? '').trim());

  const avatarColor = (seed) => {
    const palette = ['#2563eb', '#7c3aed', '#059669', '#d97706', '#e11d48', '#0891b2', '#4f46e5', '#be123c'];
    let h = 0;
    const str = String(seed || 'M');
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  };

  const initials = (from) => {
    const clean = String(from || 'U').replace(/<[^>]+>/g, '').replace(/["']/g, '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return 'M';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  };

  const senderLabel = (from) => {
    const s = String(from || 'Unknown');
    const m = s.match(/^\s*"?([^"<]+)"?\s*</);
    return (m ? m[1] : s).trim() || 'Unknown';
  };

  const fmtDate = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return String(d).slice(0, 16);
    const now = new Date();
    if (dt.toDateString() === now.toDateString()) {
      return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return dt.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const FOLDER_ICONS = {
    inbox: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    starred: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    sent: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
    drafts: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
  };

  const FOLDERS = [
    ['inbox', 'Inbox'],
    ['starred', 'Starred'],
    ['sent', 'Sent'],
    ['drafts', 'Drafts'],
    ['trash', 'Trash'],
  ];

  class LaEmail extends HTMLElement {
    static get observedAttributes() {
      return [
        'client-id', 'session-token', 'page', 'routes', 'back-url',
        'theme', 'accent', 'bg-color', 'text-color', 'radius',
        'show-branding', 'show-la-branding', 'brand-name', 'brand-logo',
        'mailbox-title', 'api-base', 'hosted-mode', 'prefer-hosted',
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
      this._drawerOpen = false;
      this._emailAddr = '';
      this._replyTo = '';
      this._replySubj = '';
      this._notice = '';
      this._noticeTimer = null;
      this._listAbort = null;
      this._msgAbort = null;
      this._msgCache = new Map();
      this._loadingUid = null;
    }

    get _apiBase() { return (this.getAttribute('api-base') || 'https://layoutaura.com/api').replace(/\/$/, ''); }
    get _clientId() { return (this.getAttribute('client-id') || '').trim(); }
    get _token() { return (this.getAttribute('session-token') || '').trim(); }
    get _theme() { return (this.getAttribute('theme') || 'light').toLowerCase() === 'dark' ? 'dark' : 'light'; }
    get _accent() { return this.getAttribute('accent') || '#2563eb'; }
    get _bg() { return this.getAttribute('bg-color') || ''; }
    get _fg() { return this.getAttribute('text-color') || ''; }
    get _radius() { return this.getAttribute('radius') || '24px'; }
    get _brandName() { return (this.getAttribute('brand-name') || '').trim(); }
    get _brandLogo() {
      const u = (this.getAttribute('brand-logo') || '').trim();
      return isSafeUrl(u) ? u : '';
    }
    get _mailboxTitle() { return (this.getAttribute('mailbox-title') || '').trim(); }
    get _backUrl() {
      const u = (this.getAttribute('back-url') || '').trim();
      return isSafeUrl(u) ? u : '';
    }
    get _showBranding() {
      const attr = this.getAttribute('show-branding') ?? this.getAttribute('show-la-branding') ?? 'true';
      return !['false', '0', 'off', 'no'].includes(String(attr).trim().toLowerCase());
    }
    get _hostedMode() { return ['true', '1', 'yes'].includes(String(this.getAttribute('hosted-mode') ?? 'false').toLowerCase()); }
    get _preferHosted() { return !['false', '0', 'off', 'no'].includes(String(this.getAttribute('prefer-hosted') ?? 'true').toLowerCase()); }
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

    disconnectedCallback() {
      if (this._listAbort) this._listAbort.abort();
      if (this._msgAbort) this._msgAbort.abort();
      if (this._noticeTimer) clearTimeout(this._noticeTimer);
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
      if (name === 'session-token') {
        this._selected = null;
        this._error = '';
        this.loadList(1, false);
        return;
      }
      this.render();
    }

    _flashNotice(text, ms = 3000) {
      if (this._noticeTimer) clearTimeout(this._noticeTimer);
      this._notice = text;
      this.render();
      if (ms > 0) {
        this._noticeTimer = setTimeout(() => {
          this._notice = '';
          this.render();
        }, ms);
      }
    }

    _headers() {
      const h = { 'Content-Type': 'application/json' };
      if (this._token) h['X-Mailbox-Session'] = this._token;
      if (this._clientId) h['X-Client-Id'] = this._clientId;
      return h;
    }

    async _navigateFolder(targetPage) {
      this._drawerOpen = false;
      const routes = this._routes || {};
      const customRoute = routes[targetPage];
      if (customRoute && isSafeUrl(customRoute)) {
        window.location.href = customRoute;
        return;
      }
      // Seamless zero-config hosted fallback via single-use 60s Cryptographic Handshake
      const onLaHost = location.hostname === 'layoutaura.com' || location.hostname.endsWith('.layoutaura.com');
      if (!onLaHost && !this._hostedMode && this._preferHosted && this._token && targetPage !== this._page && targetPage !== 'compose') {
        try {
          this._flashNotice('Opening secure hosted folder...', 0);
          const res = await fetch(`${this._apiBase}/mailbox/handshake`, {
            method: 'POST',
            headers: this._headers(),
            credentials: 'include',
            body: JSON.stringify({ page: targetPage, back_url: isSafeUrl(location.href) ? location.href : '' }),
          });
          const data = await res.json();
          if (res.ok && data.redirect_url && isSafeUrl(data.redirect_url)) {
            window.location.href = data.redirect_url;
            return;
          }
          this._notice = '';
        } catch (_) {
          this._notice = '';
        }
      }
      if (targetPage === 'compose') {
        this._replyTo = '';
        this._replySubj = '';
        this._composing = true;
        this.render();
        return;
      }
      this._composing = false;
      this._page = targetPage;
      this._selected = null;
      await this.loadList(1, false);
    }

    async loadList(pageNum = 1, append = false) {
      if (this._listAbort) this._listAbort.abort();
      const ctrl = new AbortController();
      this._listAbort = ctrl;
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
          signal: ctrl.signal,
        });
        const data = await res.json();
        if (this._listAbort !== ctrl) return;
        if (!res.ok || !data.ok) {
          this._error = data.error || `Failed to load mailbox (HTTP ${res.status})`;
          return;
        }
        this._emailAddr = data.email || '';
        this._pageNum = pageNum;
        this._hasMore = Boolean(data.has_more);
        this._items = append ? [...this._items, ...(data.items || [])] : (data.items || []);
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        this._error = e.message || 'Network error loading mailbox.';
      } finally {
        if (this._listAbort === ctrl) {
          this._loading = false;
          this.render();
        }
      }
    }

    async openMessage(uid) {
      const uidStr = String(uid ?? '');
      // Ignore duplicate clicks on the message that is already loading
      if (this._loadingUid === uidStr) return;
      const cacheKey = `${this._page}:${uidStr}`;
      const listItem = this._items.find((it) => String(it.uid) === uidStr);

      // 1. Instant optimistic selection (0ms feedback — never feels dead!)
      this._composing = false;
      this._error = '';
      if (this._msgCache.has(cacheKey)) {
        if (this._msgAbort) this._msgAbort.abort();
        this._loadingUid = null;
        this._selected = this._msgCache.get(cacheKey);
        this._items = this._items.map((it) => (String(it.uid) === uidStr ? { ...it, seen: true } : it));
        this.render();
        return;
      }

      if (this._msgAbort) this._msgAbort.abort();
      const ctrl = new AbortController();
      this._msgAbort = ctrl;
      this._loadingUid = uidStr;
      this._selected = {
        uid: uidStr,
        subject: (listItem && listItem.subject) || 'Loading…',
        from: (listItem && listItem.from) || '',
        to: (listItem && listItem.to) || this._emailAddr,
        date: (listItem && listItem.date) || '',
        flagged: Boolean(listItem && listItem.flagged),
        seen: true,
        _loading: true,
        html: '',
        text: '',
      };
      this._items = this._items.map((it) => (String(it.uid) === uidStr ? { ...it, seen: true } : it));
      this.render();

      try {
        const params = new URLSearchParams({ folder: this._page, uid: uidStr });
        const res = await fetch(`${this._apiBase}/mailbox/message?${params.toString()}`, {
          headers: this._headers(),
          credentials: 'include',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        const data = await res.json();
        if (this._msgAbort !== ctrl) return;
        if (res.ok && data.ok) {
          this._msgCache.set(cacheKey, data.message);
          this._selected = data.message;
        } else {
          this._error = data.error || 'Could not load message.';
          if (this._selected) this._selected = { ...this._selected, _loading: false, text: this._error };
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        this._error = e.message || 'Failed to open message.';
        if (this._selected) this._selected = { ...this._selected, _loading: false, text: this._error };
      } finally {
        if (this._msgAbort === ctrl) {
          this._loadingUid = null;
          this.render();
        }
      }
    }

    async runAction(uid, action, extra = {}) {
      const uidStr = String(uid ?? '');
      // Save snapshot for rollback if backend fails
      const prevItems = this._items;
      const prevSelected = this._selected;
      const cacheKey = `${this._page}:${uidStr}`;

      // 1. Apply optimistically in 0ms!
      if (action === 'move' || action === 'delete') {
        this._items = this._items.filter((i) => String(i.uid) !== uidStr);
        this._msgCache.delete(cacheKey);
        if (this._selected && String(this._selected.uid) === uidStr) this._selected = null;
        this._flashNotice(action === 'delete' ? 'Deleted permanently' : 'Moved to Trash', 2200);
      } else if (action === 'star' || action === 'unstar') {
        const flagged = action === 'star';
        this._items = this._items.map((i) => (String(i.uid) === uidStr ? { ...i, flagged } : i));
        if (this._selected && String(this._selected.uid) === uidStr) this._selected = { ...this._selected, flagged };
        if (this._msgCache.has(cacheKey)) {
          this._msgCache.set(cacheKey, { ...this._msgCache.get(cacheKey), flagged });
        }
        this.render();
      } else if (action === 'mark_unread') {
        this._items = this._items.map((i) => (String(i.uid) === uidStr ? { ...i, seen: false } : i));
        this._flashNotice('Marked unread', 1800);
      }

      // 2. Sync to IMAP in background; rollback only on failure
      try {
        const res = await fetch(`${this._apiBase}/mailbox/action`, {
          method: 'POST',
          headers: this._headers(),
          credentials: 'include',
          body: JSON.stringify({ folder: this._page, uid, action, ...extra }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        this._items = prevItems;
        this._selected = prevSelected;
        this._error = `Action failed (${action}). Restored previous state.`;
        this.render();
      }
    }

    async sendEmail(to, subject, text) {
      this._flashNotice('Sending email...', 0);
      this._error = '';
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
          this.render();
        } else {
          this._composing = false;
          this._flashNotice('Email sent!', 3000);
        }
      } catch (e) {
        this._error = e.message || 'Send failed.';
        this._notice = '';
        this.render();
      }
    }

    render() {
      const dark = this._theme === 'dark';
      const fg = this._fg || (dark ? '#f4f4f5' : '#18181b');
      const muted = dark ? '#a1a1aa' : '#5f6368';
      const surface = dark ? 'rgba(24,24,27,0.72)' : 'rgba(255,255,255,0.78)';
      const bg = this._bg || (dark ? 'linear-gradient(135deg,#09090b 0%,#111827 55%,#18181b 100%)' : 'linear-gradient(135deg,#f0f4ff 0%,#f8fafc 50%,#eef2ff 100%)');
      const border = dark ? 'rgba(255,255,255,0.11)' : 'rgba(15,23,42,0.09)';
      const hover = dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.045)';
      const activePill = dark ? 'rgba(59,130,246,0.22)' : 'rgba(211,227,253,0.95)';
      const activeText = dark ? '#93c5fd' : '#0b57d0';
      const searchBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(234,241,251,0.88)';
      const unreadCount = this._items.filter((i) => !i.seen).length;

      const brandTitle = this._mailboxTitle || this._brandName || this._emailAddr || 'Mailbox';
      const showX = this._showBranding && (this._brandName || this._mailboxTitle);

      const navHtml = FOLDERS.map(([id, lbl]) => `
        <button type="button" class="nav-btn ${this._page === id ? 'on' : ''}" data-folder="${id}">
          <span class="ico">${FOLDER_ICONS[id]}</span>
          <span class="lbl">${lbl}</span>
          ${id === 'inbox' && unreadCount > 0 ? `<span class="cnt">${unreadCount}</span>` : ''}
        </button>
      `).join('');

      const listHtml = this._loading && this._items.length === 0
        ? `<div class="empty">Loading your mailbox…</div>`
        : this._items.length === 0
        ? `<div class="empty">${this._error ? esc(this._error) : 'Your folder is empty — all caught up!'}</div>`
        : this._items.map((it) => {
          const isSel = this._selected && this._selected.uid === it.uid;
          const col = avatarColor(it.from);
          const lbl = senderLabel(it.from);
          return `
            <div class="row ${isSel ? 'sel' : ''} ${it.seen ? 'seen' : 'unread'}" data-uid="${it.uid}">
              <div class="avatar" style="background:${col};">${esc(initials(lbl))}</div>
              <div class="row-body">
                <div class="row-line">
                  <span class="from">${esc(lbl)}</span>
                  <span class="dt">${esc(fmtDate(it.date))}</span>
                </div>
                <div class="subj">${esc(it.subject || '(No subject)')}</div>
              </div>
              <button type="button" class="star-btn ${it.flagged ? 'on' : ''}" data-star="${it.uid}" data-flagged="${it.flagged ? '1' : '0'}" title="Star">${it.flagged ? '★' : '☆'}</button>
            </div>
          `;
        }).join('');

      const readerHtml = this._selected
        ? `<div class="reader">
             <div class="reader-bar">
               <button type="button" class="icon-btn back-list" id="backToList" title="Back to list">← Back</button>
               <div class="r-btns">
                 <button type="button" class="chip" id="replyBtn">↩ Reply</button>
                 <button type="button" class="chip" id="unreadBtn">Mark Unread</button>
                 <button type="button" class="chip" id="starReaderBtn">${this._selected.flagged ? '★ Starred' : '☆ Star'}</button>
                 <button type="button" class="chip danger" id="trashBtn">${this._page === 'trash' ? 'Delete' : 'Trash'}</button>
               </div>
             </div>
             <div class="reader-head">
               <div class="r-subj">${esc(this._selected.subject)}</div>
               <div class="r-sender">
                 <div class="avatar sm" style="background:${avatarColor(this._selected.from)};">${esc(initials(senderLabel(this._selected.from)))}</div>
                 <div class="min0">
                   <div class="r-from">${esc(this._selected.from)}</div>
                   <div class="r-meta">to ${esc(this._selected.to || this._emailAddr)} • ${esc(this._selected.date)}</div>
                 </div>
               </div>
             </div>
             <div class="frame-wrap">
               ${this._selected._loading
                 ? `<div class="empty" style="width:100%;display:flex;align-items:center;justify-content:center;gap:8px;">Loading message body…</div>`
                 : `<iframe class="mail-frame" sandbox="" referrerpolicy="no-referrer" srcdoc="${esc(this._selected.html || `<pre style="font-family:Inter,sans-serif;white-space:pre-wrap;padding:16px;font-size:13.5px;line-height:1.6;">${esc(this._selected.text || '')}</pre>`)}"></iframe>`}
             </div>
           </div>`
        : `<div class="empty reader-empty">
             <div class="empty-ico">✉️</div>
             <div class="empty-title">Select a message to read</div>
             <div class="empty-sub">HTML emails render safely inside an isolated sandbox.</div>
           </div>`;

      const composeHtml = this._composing
        ? `<div class="compose-dock">
             <form class="compose-card" id="composeForm">
               <div class="compose-head">
                 <span>${this._replyTo ? 'Reply' : 'New Message'}</span>
                 <button type="button" class="icon-btn" id="cancelCompose" aria-label="Close">✕</button>
               </div>
               <input name="to" type="email" required placeholder="To" value="${esc(this._replyTo)}" />
               <input name="subject" type="text" required placeholder="Subject" value="${esc(this._replySubj)}" />
               <textarea name="body" rows="8" required placeholder="Write your message…"></textarea>
               <div class="compose-foot">
                 <button type="submit" class="send-btn">Send</button>
                 <span class="compose-hint">${esc(this._emailAddr)}</span>
               </div>
             </form>
           </div>`
        : '';

      const prevScroll = this.shadowRoot.querySelector('.list')?.scrollTop || 0;
      this.shadowRoot.innerHTML = `
        <style>
          *, *::before, *::after { box-sizing: border-box; }
          :host { display: block; font-family: Inter, "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: ${esc(fg)}; }
          .shell {
            position: relative;
            background: ${bg};
            border: 1px solid ${border};
            border-radius: ${esc(this._radius)};
            overflow: hidden;
            display: flex;
            flex-direction: column;
            min-height: 600px;
            box-shadow: ${dark ? '0 20px 60px rgba(0,0,0,0.45)' : '0 18px 50px rgba(15,23,42,0.09)'};
          }
          .topbar {
            display: flex; align-items: center; gap: 10px;
            padding: 10px 14px;
            background: ${surface};
            backdrop-filter: blur(22px);
            -webkit-backdrop-filter: blur(22px);
            border-bottom: 1px solid ${border};
            z-index: 10;
          }
          .brand { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 14px; font-weight: 800; letter-spacing: -0.01em; }
          .brand-logo { width: 28px; height: 28px; border-radius: 9px; object-fit: cover; flex-shrink: 0; border: 1px solid ${border}; }
          .brand-badge { width: 28px; height: 28px; border-radius: 9px; background: ${esc(this._accent)}; color: #fff; display: flex; align-items: center; justify-content: center; font-size: 13px; flex-shrink: 0; }
          .brand-x { font-weight: 500; opacity: 0.65; font-size: 11.5px; white-space: nowrap; }
          .search { flex: 1; max-width: 520px; display: flex; align-items: center; gap: 8px; background: ${searchBg}; border: 1px solid ${border}; border-radius: 999px; padding: 6px 14px; margin: 0 auto; }
          .search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: inherit; font-size: 13px; }
          .search button { border: 0; background: transparent; color: ${muted}; cursor: pointer; font-weight: 700; font-size: 12px; }
          .icon-btn { border: 0; background: transparent; color: inherit; border-radius: 999px; padding: 6px 9px; cursor: pointer; font-size: 14px; font-weight: 700; text-decoration: none; }
          .icon-btn:hover { background: ${hover}; }
          .menu-btn { display: none; }
          .compose-top { display: none; background: ${esc(this._accent)}; color: #fff; border: 0; border-radius: 999px; padding: 7px 14px; font-size: 12px; font-weight: 700; cursor: pointer; }
          .workspace { flex: 1; display: grid; grid-template-columns: 208px 340px 1fr; min-height: 500px; position: relative; }
          .sidebar {
            padding: 12px 10px;
            background: ${surface};
            backdrop-filter: blur(20px);
            -webkit-backdrop-filter: blur(20px);
            border-right: 1px solid ${border};
            display: flex; flex-direction: column; gap: 4px;
          }
          .compose-fab {
            display: flex; align-items: center; gap: 10px;
            width: fit-content; padding: 13px 20px; margin: 0 0 10px 4px;
            border: 1px solid ${border}; border-radius: 16px;
            background: ${dark ? 'rgba(59,130,246,0.92)' : '#c2e7ff'};
            color: ${dark ? '#fff' : '#001d35'};
            font-size: 13px; font-weight: 700; cursor: pointer;
            box-shadow: 0 4px 14px rgba(15,23,42,0.12);
          }
          .compose-fab:hover { filter: brightness(0.97); }
          .nav-btn {
            display: flex; align-items: center; gap: 10px; width: 100%;
            padding: 8px 14px; border: 0; border-radius: 999px;
            background: transparent; color: inherit; font-size: 13px; font-weight: 500;
            cursor: pointer; text-align: left;
          }
          .nav-btn:hover { background: ${hover}; }
          .nav-btn.on { background: ${activePill}; color: ${activeText}; font-weight: 700; }
          .nav-btn .ico { display: flex; align-items: center; opacity: 0.9; }
          .nav-btn .lbl { flex: 1; }
          .nav-btn .cnt { font-size: 11px; font-weight: 800; }
          .list {
            background: ${surface};
            backdrop-filter: blur(18px);
            -webkit-backdrop-filter: blur(18px);
            border-right: 1px solid ${border};
            overflow-y: auto; max-height: 620px;
          }
          .row {
            display: flex; align-items: flex-start; gap: 10px;
            padding: 12px 14px; border-bottom: 1px solid ${border}; cursor: pointer;
            transition: background 0.12s ease;
          }
          .row:hover { background: ${hover}; }
          .row.sel { background: ${activePill}; }
          .row.unread .from, .row.unread .subj, .row.unread .dt { font-weight: 800; color: ${esc(fg)}; }
          .avatar { width: 34px; height: 34px; border-radius: 999px; color: #fff; font-size: 12px; font-weight: 800; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
          .avatar.sm { width: 32px; height: 32px; font-size: 11px; }
          .row-body { flex: 1; min-width: 0; }
          .row-line { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
          .from { font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: ${muted}; }
          .subj { font-size: 12.5px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: ${muted}; }
          .dt { font-size: 10.5px; color: ${muted}; flex-shrink: 0; }
          .star-btn { border: 0; background: transparent; cursor: pointer; font-size: 15px; color: ${muted}; padding: 2px 0 0; opacity: 0.55; }
          .star-btn.on { color: #f59e0b; opacity: 1; }
          .reader-pane { background: ${dark ? 'rgba(9,9,11,0.55)' : 'rgba(255,255,255,0.65)'}; backdrop-filter: blur(18px); display: flex; flex-direction: column; min-width: 0; }
          .reader { display: flex; flex-direction: column; height: 100%; }
          .reader-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; border-bottom: 1px solid ${border}; }
          .back-list { display: none; font-size: 12px; }
          .r-btns { display: flex; flex-wrap: wrap; gap: 6px; }
          .chip { border: 1px solid ${border}; background: ${surface}; color: inherit; border-radius: 999px; padding: 5px 11px; font-size: 11.5px; font-weight: 600; cursor: pointer; }
          .chip:hover { background: ${hover}; }
          .chip.danger { color: #e11d48; }
          .reader-head { padding: 16px 18px 12px; border-bottom: 1px solid ${border}; }
          .r-subj { font-size: 18px; font-weight: 700; letter-spacing: -0.015em; }
          .r-sender { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
          .min0 { min-width: 0; }
          .r-from { font-size: 12.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .r-meta { font-size: 11px; color: ${muted}; }
          .frame-wrap { flex: 1; padding: 10px; display: flex; }
          .mail-frame { flex: 1; width: 100%; min-height: 360px; border: 1px solid ${border}; border-radius: 14px; background: #fff; }
          .empty { padding: 48px 20px; text-align: center; font-size: 13px; color: ${muted}; }
          .empty-ico { font-size: 36px; margin-bottom: 8px; opacity: 0.7; }
          .empty-title { font-size: 14px; font-weight: 700; color: ${esc(fg)}; }
          .empty-sub { font-size: 12px; margin-top: 4px; }
          .toast { padding: 8px 14px; font-size: 12px; font-weight: 600; background: #ecfdf5; color: #065f46; border-bottom: 1px solid ${border}; }
          .err { padding: 8px 14px; font-size: 12px; font-weight: 600; background: #fef2f2; color: #991b1b; border-bottom: 1px solid ${border}; }
          .compose-dock { position: absolute; right: 18px; bottom: 42px; width: min(440px, calc(100% - 24px)); z-index: 30; }
          .compose-card { background: ${dark ? '#18181b' : '#ffffff'}; border: 1px solid ${border}; border-radius: 18px; box-shadow: 0 24px 64px rgba(0,0,0,0.28); overflow: hidden; display: flex; flex-direction: column; }
          .compose-head { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: ${dark ? '#27272a' : '#f2f6fc'}; font-size: 12.5px; font-weight: 700; }
          .compose-card input { width: 100%; border: 0; border-bottom: 1px solid ${border}; padding: 10px 14px; background: transparent; color: inherit; font-size: 13px; outline: 0; }
          .compose-card textarea { width: 100%; border: 0; padding: 12px 14px; background: transparent; color: inherit; font-family: inherit; font-size: 13px; outline: 0; resize: vertical; }
          .compose-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; border-top: 1px solid ${border}; }
          .send-btn { background: ${esc(this._accent)}; color: #fff; border: 0; border-radius: 999px; padding: 8px 20px; font-size: 12.5px; font-weight: 700; cursor: pointer; }
          .compose-hint { font-size: 10.5px; color: ${muted}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .foot { padding: 7px 14px; border-top: 1px solid ${border}; background: ${surface}; font-size: 10.5px; color: ${muted}; display: flex; justify-content: space-between; gap: 8px; }
          .foot a { color: inherit; font-weight: 700; text-decoration: none; }
          .scrim { display: none; }

          @media (max-width: 900px) {
            .menu-btn { display: inline-flex; }
            .compose-top { display: inline-flex; }
            .brand-x { display: none; }
            .workspace { grid-template-columns: 1fr; }
            .sidebar {
              position: absolute; inset: 0 auto 0 0; width: 230px; z-index: 25;
              transform: translateX(${this._drawerOpen ? '0' : '-105%'});
              transition: transform 0.2s ease;
              box-shadow: 12px 0 40px rgba(0,0,0,0.2);
            }
            .scrim { display: ${this._drawerOpen ? 'block' : 'none'}; position: absolute; inset: 0; background: rgba(0,0,0,0.35); z-index: 20; }
            .list { display: ${this._selected ? 'none' : 'block'}; max-height: none; border-right: 0; }
            .reader-pane { display: ${this._selected ? 'flex' : 'none'}; }
            .back-list { display: inline-flex; }
            .compose-dock { position: fixed; inset: auto 10px 10px 10px; width: auto; }
          }
        </style>
        <div class="shell">
          <div class="topbar">
            <button type="button" class="icon-btn menu-btn" id="menuBtn" aria-label="Folders">☰</button>
            ${this._backUrl ? `<a class="icon-btn" href="${esc(this._backUrl)}" title="Back">←</a>` : ''}
            <div class="brand">
              ${this._brandLogo
                ? `<img class="brand-logo" src="${esc(this._brandLogo)}" alt="${esc(brandTitle)}" />`
                : `<div class="brand-badge">${esc(initials(brandTitle).slice(0, 1))}</div>`}
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(brandTitle)}</span>
              ${showX ? `<span class="brand-x">× LayoutAura</span>` : ''}
            </div>
            <form class="search" id="searchForm">
              <span>🔍</span>
              <input name="q" placeholder="Search mail" value="${esc(this._query)}" />
              <button type="submit">Go</button>
            </form>
            <button type="button" class="icon-btn" id="refreshBtn" title="Refresh">↻</button>
            <button type="button" class="compose-top" id="composeTopBtn">+ Compose</button>
          </div>
          ${this._notice ? `<div class="toast">${esc(this._notice)}</div>` : ''}
          ${this._error ? `<div class="err">${esc(this._error)}</div>` : ''}
          <div class="workspace">
            <div class="scrim" id="scrim"></div>
            <aside class="sidebar">
              <button type="button" class="compose-fab" id="composeBtn">✏️ <span>Compose</span></button>
              ${navHtml}
            </aside>
            <section class="list">
              ${listHtml}
              ${this._hasMore ? `<div style="padding:10px;"><button type="button" class="chip" style="width:100%;" id="loadMoreBtn">Load more</button></div>` : ''}
            </section>
            <main class="reader-pane">${readerHtml}</main>
          </div>
          ${composeHtml}
          ${this._showBranding ? `<div class="foot"><span></span><a href="https://layoutaura.com" target="_blank" rel="noopener">Powered by LayoutAura</a></div>` : ''}
        </div>
      `;

      this.shadowRoot.getElementById('menuBtn')?.addEventListener('click', () => { this._drawerOpen = !this._drawerOpen; this.render(); });
      this.shadowRoot.getElementById('scrim')?.addEventListener('click', () => { this._drawerOpen = false; this.render(); });
      this.shadowRoot.getElementById('refreshBtn')?.addEventListener('click', () => this.loadList(1, false));
      this.shadowRoot.getElementById('backToList')?.addEventListener('click', () => { this._selected = null; this.render(); });
      this.shadowRoot.querySelectorAll('[data-folder]').forEach((b) =>
        b.addEventListener('click', () => this._navigateFolder(b.dataset.folder))
      );
      this.shadowRoot.getElementById('composeBtn')?.addEventListener('click', () => this._navigateFolder('compose'));
      this.shadowRoot.getElementById('composeTopBtn')?.addEventListener('click', () => this._navigateFolder('compose'));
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
          this.openMessage(String(row.dataset.uid));
        })
      );
      this.shadowRoot.querySelectorAll('.star-btn').forEach((sb) =>
        sb.addEventListener('click', (e) => {
          e.stopPropagation();
          this.runAction(String(sb.dataset.star), sb.dataset.flagged === '1' ? 'unstar' : 'star');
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
      this.shadowRoot.getElementById('starReaderBtn')?.addEventListener('click', () => {
        if (!this._selected) return;
        this.runAction(this._selected.uid, this._selected.flagged ? 'unstar' : 'star');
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
      const nextList = this.shadowRoot.querySelector('.list');
      if (nextList && prevScroll > 0) nextList.scrollTop = prevScroll;
    }
  }

  customElements.define('la-email', LaEmail);
})();
