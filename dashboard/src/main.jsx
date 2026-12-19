import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

// Patch global fetch to inject Authorization header for all /api/ requests
const _originalFetch = window.fetch.bind(window);

function apiUrlString(input) {
  if (typeof input === 'string') return input;
  if (typeof URL !== 'undefined' && input instanceof URL) return input.href;
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return '';
}

// Expired/invalid login token: drop it and reload so the login screen shows.
function handleExpiredSession(res, href, token) {
  if (res.status === 401 && token && !href.includes('/auth/login') && localStorage.getItem('isa_auth_token') === token) {
    res.clone().json().then((b) => {
      if (b && b.error === 'Invalid or expired token') {
        localStorage.removeItem('isa_auth_token');
        window.location.reload();
      }
    }).catch(() => {});
  }
  return res;
}

window.fetch = function (input, init = {}) {
  const token = localStorage.getItem('isa_auth_token');
  const href = apiUrlString(input);
  if (!token || !href.includes('/api/')) {
    return _originalFetch(input, init);
  }

  if (typeof Request !== 'undefined' && input instanceof Request) {
    const headers = new Headers(input.headers);
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return _originalFetch(new Request(input, { headers }), init).then((r) => handleExpiredSession(r, href, token));
  }

  const headers = new Headers(init.headers || {});
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return _originalFetch(input, { ...init, headers }).then((r) => handleExpiredSession(r, href, token));
};

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
