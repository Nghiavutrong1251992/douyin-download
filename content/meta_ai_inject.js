// Injected into MAIN world on meta.ai
// Intercepts GraphQL/API responses & SSR JSON to capture full-resolution generated image URLs
// before any client-side download watermarking.
(function () {
  'use strict';

  window.__META_AI_IMAGES__ = window.__META_AI_IMAGES__ || [];
  window.__META_AI_LAST_PROMPT__ = window.__META_AI_LAST_PROMPT__ || '';

  function isLikelyGeneratedImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const u = url.trim();
    if (!u.startsWith('http://') && !u.startsWith('https://')) return false;
    const lower = u.toLowerCase();
    if (lower.includes('static.xx.fbcdn.net') || lower.includes('/rsrc.php/') ||
        lower.includes('emoji') || lower.includes('favicon') ||
        lower.includes('.js') || lower.includes('.css') || lower.includes('.svg') ||
        lower.includes('.woff') || lower.includes('.mp4')) {
      return false;
    }
    return lower.includes('fbcdn.net') || lower.includes('scontent') ||
           lower.includes('fbsbx.com') || lower.includes('cdninstagram.com') ||
           (lower.includes('meta.ai') && (lower.includes('image') || lower.includes('media') || lower.includes('imagine')));
  }

  function harvestMetaAiPayload(obj, depth = 0, found = []) {
    if (!obj || typeof obj !== 'object' || depth > 14) return found;

    if (typeof obj.prompt === 'string' && obj.prompt.trim().length > 2) {
      window.__META_AI_LAST_PROMPT__ = obj.prompt.trim();
    }

    const urlFields = ['full_uri', 'high_res_uri', 'original_uri', 'uri', 'url', 'image_url', 'src', 'media_url'];
    for (const f of urlFields) {
      if (typeof obj[f] === 'string' && isLikelyGeneratedImageUrl(obj[f])) {
        const clean = obj[f].replace(/^http:/, 'https:');
        if (!found.includes(clean)) found.push(clean);
      }
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        harvestMetaAiPayload(obj[i], depth + 1, found);
      }
    } else {
      const keys = Object.keys(obj);
      for (let i = 0; i < keys.length; i++) {
        const val = obj[keys[i]];
        if (val && typeof val === 'object') {
          harvestMetaAiPayload(val, depth + 1, found);
        }
      }
    }
    return found;
  }

  function processRawResponse(rawText) {
    if (!rawText || typeof rawText !== 'string') return;
    if (!rawText.includes('fbcdn') && !rawText.includes('scontent') && !rawText.includes('fbsbx') && !rawText.includes('cdninstagram')) return;

    const lines = rawText.split('\n');
    const batch = [];
    for (let line of lines) {
      line = line.trim();
      if (!line) continue;
      if (line.startsWith('for (;;);')) line = line.slice(9).trim();
      if (!line.startsWith('{') && !line.startsWith('[')) continue;
      try {
        const parsed = JSON.parse(line);
        harvestMetaAiPayload(parsed, 0, batch);
      } catch (_) {}
    }

    if (batch.length > 0) {
      for (const u of batch) {
        if (!window.__META_AI_IMAGES__.includes(u)) {
          window.__META_AI_IMAGES__.push(u);
        }
      }
      if (window.__META_AI_IMAGES__.length > 50) {
        window.__META_AI_IMAGES__ = window.__META_AI_IMAGES__.slice(-50);
      }
    }
  }

  // Scan initial SSR JSON scripts on page load
  try {
    document.querySelectorAll('script[type="application/json"], script[data-sjs]').forEach(s => {
      if (s.textContent) processRawResponse(s.textContent);
    });
  } catch (_) {}

  // Intercept fetch
  try {
    const origFetch = window.fetch;
    window.fetch = function () {
      const arg = arguments[0];
      const urlStr = typeof arg === 'string' ? arg : (arg?.url || '');
      const promise = origFetch.apply(this, arguments);
      if (urlStr && (urlStr.includes('graphql') || urlStr.includes('/api/') || urlStr.includes('imagine'))) {
        promise.then(res => {
          try {
            res.clone().text().then(txt => processRawResponse(txt)).catch(() => {});
          } catch (_) {}
        }).catch(() => {});
      }
      return promise;
    };
  } catch (_) {}

  // Intercept XHR
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this._metaUrl = typeof url === 'string' ? url : '';
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        if (this._metaUrl && (this._metaUrl.includes('graphql') || this._metaUrl.includes('/api/') || this._metaUrl.includes('imagine'))) {
          processRawResponse(this.responseText);
        }
      });
      return origSend.apply(this, arguments);
    };
  } catch (_) {}

  window.addEventListener('message', (event) => {
    if (!event.data || event.data.type !== 'REQ_EXTRACT_META_AI') return;
    window.postMessage({
      type: 'RES_EXTRACT_META_AI',
      payload: {
        images: [...(window.__META_AI_IMAGES__ || [])],
        prompt: window.__META_AI_LAST_PROMPT__ || ''
      }
    }, '*');
  });
})();
