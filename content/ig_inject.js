// Injected into MAIN world on instagram.com
// Responsible for: intercepting Instagram GraphQL/REST API & SSR JSON payloads,
// caching HD images (including carousels), and extracting clean captions & metadata.
(function () {
  'use strict';

  window.__IG_POST_CACHE__ = window.__IG_POST_CACHE__ || {};
  window.__IG_LAST_ACTIVE_SHORTCODE__ = window.__IG_LAST_ACTIVE_SHORTCODE__ || '';

  // ===== 1. Helpers: Shortcode <-> Media ID & URL Cleaning =====
  function shortcodeToMediaId(shortcode) {
    if (!shortcode || typeof shortcode !== 'string') return '';
    // Standard Instagram shortcodes are 11 chars (or up to ~14); private/collab can be longer
    if (shortcode.length > 20) return '';
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (let i = 0; i < shortcode.length; i++) {
      const idx = alphabet.indexOf(shortcode[i]);
      if (idx === -1) return '';
      id = id * 64n + BigInt(idx);
    }
    return id.toString();
  }

  function normalizeIgUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let u = rawUrl.trim();
    if (u.startsWith('//')) u = 'https:' + u;
    if (!u.startsWith('http')) return '';
    return u.replace(/^http:/, 'https:');
  }

  function pickBestImageFromCandidates(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    let bestUrl = '';
    let bestScore = -1;
    for (const c of candidates) {
      if (!c || !c.url) continue;
      const w = Number(c.width || c.config_width || 0);
      const h = Number(c.height || c.config_height || 0);
      const score = w * h || w;
      if (score > bestScore) {
        bestScore = score;
        bestUrl = normalizeIgUrl(c.url);
      }
    }
    return bestUrl || normalizeIgUrl(candidates[0]?.url || '');
  }

  // ===== 2. Helper: Clean & Strip Hashtags from IG Caption =====
  function cleanIgCaption(text) {
    if (!text || typeof text !== 'string') return { clean: '', hashtags: [] };

    const hashtags = [];
    const hashMatches = text.match(/[#＃][\p{L}\p{N}_]+/gu) || [];
    for (const tag of hashMatches) {
      const cleanTag = tag.replace(/^[#＃]+/, '').trim();
      if (cleanTag && !hashtags.includes(cleanTag)) {
        hashtags.push(cleanTag);
      }
    }

    let cleaned = text
      // Remove hashtags
      .replace(/[#＃][\p{L}\p{N}_]+/gu, ' ')
      // Remove trailing/inline dots or separators left behind by hashtag blocks
      .replace(/^[ \t]*[•·.\-_|]+[ \t]*$/gm, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n')
      .trim();

    return { clean: cleaned, hashtags };
  }

  // ===== 3. Helper: Normalize a harvested IG media object =====
  function normalizeIgMediaObject(obj) {
    if (!obj || typeof obj !== 'object') return null;

    const shortcode = obj.code || obj.shortcode || '';
    const pk = obj.pk ? String(obj.pk) : (obj.id ? String(obj.id).split('_')[0] : '');
    if (!shortcode && !pk) return null;

    const images = [];
    let videoUrl = '';

    // Case A: Carousel (v1 REST / xdt_api)
    if (Array.isArray(obj.carousel_media) && obj.carousel_media.length > 0) {
      for (const child of obj.carousel_media) {
        if (!child) continue;
        const imgUrl = pickBestImageFromCandidates(child.image_versions2?.candidates) ||
          normalizeIgUrl(child.display_url || '');
        if (imgUrl && !images.includes(imgUrl)) {
          images.push(imgUrl);
        }
      }
    }
    // Case B: Carousel (GraphQL edge_sidecar_to_children)
    else if (obj.edge_sidecar_to_children && Array.isArray(obj.edge_sidecar_to_children.edges)) {
      for (const edge of obj.edge_sidecar_to_children.edges) {
        const node = edge?.node;
        if (!node) continue;
        const imgUrl = pickBestImageFromCandidates(node.display_resources) ||
          pickBestImageFromCandidates(node.image_versions2?.candidates) ||
          normalizeIgUrl(node.display_url || '');
        if (imgUrl && !images.includes(imgUrl)) {
          images.push(imgUrl);
        }
      }
    }
    // Case C: Single photo or video cover
    else {
      const imgUrl = pickBestImageFromCandidates(obj.image_versions2?.candidates) ||
        pickBestImageFromCandidates(obj.display_resources) ||
        normalizeIgUrl(obj.display_url || '');
      if (imgUrl) {
        images.push(imgUrl);
      }
    }

    if (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) {
      videoUrl = normalizeIgUrl(obj.video_versions[0]?.url || '');
    } else if (obj.video_url) {
      videoUrl = normalizeIgUrl(obj.video_url);
    }

    if (images.length === 0 && !videoUrl) return null;

    // Caption
    let rawDesc = '';
    if (typeof obj.caption === 'string') {
      rawDesc = obj.caption;
    } else if (obj.caption && typeof obj.caption.text === 'string') {
      rawDesc = obj.caption.text;
    } else if (obj.edge_media_to_caption?.edges?.[0]?.node?.text) {
      rawDesc = obj.edge_media_to_caption.edges[0].node.text;
    }
    const { clean: descClean, hashtags } = cleanIgCaption(rawDesc);

    // Author
    const userObj = obj.user || obj.owner || {};
    const author = userObj.username || userObj.full_name || 'Tác giả Instagram';
    const authorId = userObj.pk ? String(userObj.pk) : (userObj.id ? String(userObj.id) : '');
    const avatar = normalizeIgUrl(
      userObj.hd_profile_pic_url_info?.url ||
      userObj.profile_pic_url_hd ||
      userObj.profile_pic_url ||
      ''
    );

    // Timestamp
    const tsSec = Number(obj.taken_at || obj.taken_at_timestamp || 0);
    const createTimestamp = tsSec > 0 ? tsSec * 1000 : 0;
    let createTime = 'Gần đây';
    if (createTimestamp > 0) {
      try {
        const d = new Date(createTimestamp);
        createTime = d.toLocaleString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric'
        });
      } catch (e) { }
    }

    const postUrl = shortcode
      ? `https://www.instagram.com/p/${shortcode}/`
      : window.location.href;

    return {
      success: true,
      platform: 'instagram',
      type: images.length > 0 ? 'note' : 'video',
      title: descClean ? (descClean.slice(0, 80) + (descClean.length > 80 ? '...' : '')) : `Bài viết Instagram (${author})`,
      desc: descClean,
      rawDesc: rawDesc,
      images: images,
      livePhotos: [],
      videoUrl: images.length > 0 ? '' : videoUrl,
      author: author,
      authorId: authorId,
      avatar: avatar,
      itemId: shortcode || pk || ('ig_' + Date.now()),
      shortcode: shortcode,
      url: postUrl,
      createTime: createTime,
      createTimestamp: createTimestamp,
      hashtags: hashtags
    };
  }

  // ===== 4. Recursive Payload Harvester =====
  function harvestIgPostsFromPayload(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 12) return;

    const looksLikeMedia = (obj.code || obj.shortcode) &&
      (obj.image_versions2 || obj.carousel_media || obj.display_url || obj.display_resources || obj.edge_sidecar_to_children);

    if (looksLikeMedia) {
      const normalized = normalizeIgMediaObject(obj);
      if (normalized && normalized.images.length > 0) {
        const keys = [obj.code, obj.shortcode, obj.pk ? String(obj.pk) : '', obj.id ? String(obj.id).split('_')[0] : ''].filter(Boolean);
        for (const k of keys) {
          const existing = window.__IG_POST_CACHE__[k];
          // Prefer entry with more images or with caption/author info
          if (!existing ||
            normalized.images.length > existing.images.length ||
            (normalized.images.length === existing.images.length && normalized.rawDesc && !existing.rawDesc)) {
            window.__IG_POST_CACHE__[k] = normalized;
          }
        }
        if (normalized.shortcode) {
          window.__IG_LAST_ACTIVE_SHORTCODE__ = normalized.shortcode;
        }
      }
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        harvestIgPostsFromPayload(obj[i], depth + 1);
      }
    } else {
      const keys = Object.keys(obj);
      for (let i = 0; i < keys.length; i++) {
        const val = obj[keys[i]];
        if (val && typeof val === 'object') {
          harvestIgPostsFromPayload(val, depth + 1);
        }
      }
    }
  }

  function scanInlineJsonScripts() {
    try {
      const scripts = document.querySelectorAll('script[type="application/json"], script[data-sjs]');
      for (const s of scripts) {
        const text = s.textContent || '';
        if (!text || text.length < 50) continue;
        if (text.includes('image_versions2') || text.includes('carousel_media') ||
          text.includes('xdt_shortcode_media') || text.includes('display_url') ||
          text.includes('xdt_api__v1__media')) {
          try {
            const parsed = JSON.parse(text);
            harvestIgPostsFromPayload(parsed);
          } catch (e) { }
        }
      }
    } catch (e) { }
  }

  scanInlineJsonScripts();

  // ===== 5. Intercept XHR & fetch for GraphQL / v1 API =====
  function tryParseAndHarvest(rawText) {
    if (!rawText || typeof rawText !== 'string') return;
    let text = rawText.trim();
    if (text.startsWith('for (;;);')) {
      text = text.slice(9).trim();
    }
    if (!text.startsWith('{') && !text.startsWith('[')) return;
    if (!text.includes('image_versions2') && !text.includes('carousel_media') &&
      !text.includes('display_url') && !text.includes('shortcode_media')) {
      return;
    }
    try {
      const data = JSON.parse(text);
      harvestIgPostsFromPayload(data);
    } catch (e) { }
  }

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      this._igUrl = typeof url === 'string' ? url : '';
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        try {
          if (this._igUrl && (
            this._igUrl.includes('/graphql') ||
            this._igUrl.includes('/api/v1/') ||
            this._igUrl.includes('__a=1')
          )) {
            tryParseAndHarvest(this.responseText);
          }
        } catch (e) { }
      });
      return origSend.apply(this, arguments);
    };
  } catch (e) { }

  try {
    const origFetch = window.fetch;
    window.fetch = function () {
      const urlArg = arguments[0];
      const urlStr = typeof urlArg === 'string' ? urlArg : (urlArg?.url || '');
      const promise = origFetch.apply(this, arguments);

      if (urlStr && (
        urlStr.includes('/graphql') ||
        urlStr.includes('/api/v1/') ||
        urlStr.includes('__a=1')
      )) {
        promise.then(res => {
          try {
            const clone = res.clone();
            clone.text().then(txt => tryParseAndHarvest(txt)).catch(() => { });
          } catch (e) { }
        }).catch(() => { });
      }
      return promise;
    };
  } catch (e) { }

  // ===== 6. Direct API Fetch Fallback by Shortcode =====
  async function fetchPostByShortcode(shortcode) {
    if (!shortcode) return null;

    // Re-scan inline scripts first (in case SSR scripts hydrated after load)
    scanInlineJsonScripts();
    if (window.__IG_POST_CACHE__[shortcode]) {
      return window.__IG_POST_CACHE__[shortcode];
    }

    const headers = {
      'X-IG-App-ID': '936619743392459',
      'X-Requested-With': 'XMLHttpRequest'
    };

    // Attempt 1: /api/v1/media/{mediaId}/info/
    const mediaId = shortcodeToMediaId(shortcode);
    if (mediaId) {
      try {
        const res = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
          credentials: 'include',
          headers
        });
        if (res.ok) {
          const text = await res.text();
          tryParseAndHarvest(text);
          if (window.__IG_POST_CACHE__[shortcode]) {
            return window.__IG_POST_CACHE__[shortcode];
          }
        }
      } catch (e) { }
    }

    // Attempt 2: /p/{shortcode}/?__a=1&__d=dis
    try {
      const res = await fetch(`https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`, {
        credentials: 'include',
        headers
      });
      if (res.ok) {
        const text = await res.text();
        tryParseAndHarvest(text);
        if (window.__IG_POST_CACHE__[shortcode]) {
          return window.__IG_POST_CACHE__[shortcode];
        }
      }
    } catch (e) { }

    return null;
  }

  // ===== 7. Respond to Content Script Extraction Requests =====
  window.addEventListener('message', async (event) => {
    if (!event.data || event.data.type !== 'REQ_EXTRACT_IG') return;

    try {
      let targetShortcode = event.data.shortcode || '';
      if (!targetShortcode) {
        const pathMatch = window.location.pathname.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
        if (pathMatch) targetShortcode = pathMatch[1];
      }

      if (targetShortcode) {
        if (window.__IG_POST_CACHE__[targetShortcode]) {
          window.postMessage({
            type: 'RES_EXTRACT_IG',
            payload: window.__IG_POST_CACHE__[targetShortcode]
          }, '*');
          return;
        }

        const fetched = await fetchPostByShortcode(targetShortcode);
        if (fetched) {
          window.postMessage({
            type: 'RES_EXTRACT_IG',
            payload: fetched
          }, '*');
          return;
        }
      }

      // If no specific shortcode or not found, scan inline scripts once more
      scanInlineJsonScripts();
      if (targetShortcode && window.__IG_POST_CACHE__[targetShortcode]) {
        window.postMessage({
          type: 'RES_EXTRACT_IG',
          payload: window.__IG_POST_CACHE__[targetShortcode]
        }, '*');
        return;
      }

      window.postMessage({ type: 'RES_EXTRACT_IG', payload: null }, '*');
    } catch (err) {
      window.postMessage({ type: 'RES_EXTRACT_IG', payload: null }, '*');
    }
  });
})();
