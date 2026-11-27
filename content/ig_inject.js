// Injected into MAIN world on instagram.com
// Responsible for: intercepting Instagram GraphQL & REST API responses, scanning SSR JSON payloads,
// caching HD single/carousel media by shortcode & pk, and fetching full post info on demand.
(function () {
  'use strict';

  window.__IG_POST_CACHE__ = window.__IG_POST_CACHE__ || {};
  window.__IG_LAST_ACTIVE_SHORTCODE__ = window.__IG_LAST_ACTIVE_SHORTCODE__ || '';

  const IG_APP_ID = '936619743392459';
  const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  // ===== 1. Helper: Convert Instagram Shortcode <-> Numeric Media ID =====
  function shortcodeToMediaId(shortcode) {
    if (!shortcode || typeof shortcode !== 'string') return '';
    // Strip any query/extra segments; standard shortcodes are 11 chars (or up to ~19 for private/vanity)
    const clean = shortcode.trim().split(/[/?#]/)[0];
    if (!clean) return '';
    try {
      let id = 0n;
      for (let i = 0; i < clean.length; i++) {
        const idx = IG_ALPHABET.indexOf(clean[i]);
        if (idx === -1) return '';
        id = (id * 64n) + BigInt(idx);
      }
      return id.toString();
    } catch (e) {
      return '';
    }
  }

  function getCookie(name) {
    try {
      const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) {
      return '';
    }
  }

  // ===== 2. Helper: Clean & Normalize Instagram Media URL =====
  function cleanIgUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let u = rawUrl.trim();
    if (u.startsWith('//')) u = 'https:' + u;
    if (!u.startsWith('http')) return '';
    return u.replace(/^http:/, 'https:');
  }

  function pickBestCandidate(candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    let best = null;
    let bestArea = -1;
    for (const c of candidates) {
      const url = cleanIgUrl(c?.url || c?.src);
      if (!url) continue;
      const w = Number(c.width || c.config_width || 0);
      const h = Number(c.height || c.config_height || 0);
      const area = w * h;
      if (!best || area > bestArea) {
        best = url;
        bestArea = area;
      }
    }
    return best || '';
  }

  function pickBestVideo(videoVersions) {
    if (!Array.isArray(videoVersions) || videoVersions.length === 0) return '';
    let best = null;
    let bestArea = -1;
    for (const v of videoVersions) {
      const url = cleanIgUrl(v?.url);
      if (!url) continue;
      const w = Number(v.width || 0);
      const h = Number(v.height || 0);
      const area = w * h;
      if (!best || area > bestArea) {
        best = url;
        bestArea = area;
      }
    }
    return best || '';
  }

  function formatIgTimestamp(tsSeconds) {
    if (!tsSeconds) return 'Gần đây';
    try {
      const ms = Number(tsSeconds) > 1e12 ? Number(tsSeconds) : Number(tsSeconds) * 1000;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleString('vi-VN', {
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit'
        });
      }
    } catch (e) { }
    return 'Gần đây';
  }

  // ===== 3. Helper: Normalize either REST/Polaris v1 or GraphQL media object =====
  function normalizeIgMedia(obj) {
    if (!obj || typeof obj !== 'object') return null;

    const shortcode = obj.code || obj.shortcode || '';
    const pk = obj.pk ? String(obj.pk) : (obj.id ? String(obj.id).split('_')[0] : '');

    // Must look like an actual media post (has images, carousel, or video)
    const hasCarousel = Array.isArray(obj.carousel_media) && obj.carousel_media.length > 0;
    const hasSidecar = Array.isArray(obj.edge_sidecar_to_children?.edges) && obj.edge_sidecar_to_children.edges.length > 0;
    const hasV1Image = Array.isArray(obj.image_versions2?.candidates) && obj.image_versions2.candidates.length > 0;
    const hasGqlImage = Boolean(obj.display_url) || (Array.isArray(obj.display_resources) && obj.display_resources.length > 0);
    const hasVideo = Boolean(obj.video_url) || (Array.isArray(obj.video_versions) && obj.video_versions.length > 0);

    if (!shortcode && !pk) return null;
    if (!hasCarousel && !hasSidecar && !hasV1Image && !hasGqlImage && !hasVideo) return null;

    const images = [];
    const livePhotos = [];
    let videoUrl = '';

    const pushUniqueImage = (url) => {
      const clean = cleanIgUrl(url);
      if (clean && !images.includes(clean)) images.push(clean);
      return clean;
    };

    if (hasCarousel) {
      for (const slide of obj.carousel_media) {
        const slideImg = pickBestCandidate(slide.image_versions2?.candidates) || cleanIgUrl(slide.display_url);
        const addedImg = pushUniqueImage(slideImg);
        const slideVid = pickBestVideo(slide.video_versions) || cleanIgUrl(slide.video_url);
        if (slideVid && addedImg) {
          livePhotos.push({
            index: images.indexOf(addedImg),
            imageUrl: addedImg,
            videoUrl: slideVid
          });
        }
      }
    } else if (hasSidecar) {
      for (const edge of obj.edge_sidecar_to_children.edges) {
        const node = edge?.node;
        if (!node) continue;
        const slideImg = pickBestCandidate(node.display_resources) ||
          pickBestCandidate(node.image_versions2?.candidates) ||
          cleanIgUrl(node.display_url);
        const addedImg = pushUniqueImage(slideImg);
        const slideVid = cleanIgUrl(node.video_url) || pickBestVideo(node.video_versions);
        if (slideVid && addedImg) {
          livePhotos.push({
            index: images.indexOf(addedImg),
            imageUrl: addedImg,
            videoUrl: slideVid
          });
        }
      }
    } else {
      const mainImg = pickBestCandidate(obj.image_versions2?.candidates) ||
        pickBestCandidate(obj.display_resources) ||
        cleanIgUrl(obj.display_url);
      pushUniqueImage(mainImg);
      videoUrl = pickBestVideo(obj.video_versions) || cleanIgUrl(obj.video_url);
    }

    if (images.length === 0 && !videoUrl) return null;

    // Caption
    let caption = '';
    if (typeof obj.caption === 'string') {
      caption = obj.caption;
    } else if (obj.caption && typeof obj.caption.text === 'string') {
      caption = obj.caption.text;
    } else if (Array.isArray(obj.edge_media_to_caption?.edges) && obj.edge_media_to_caption.edges[0]?.node?.text) {
      caption = obj.edge_media_to_caption.edges[0].node.text;
    }
    caption = caption.trim();

    // Author & avatar
    const userObj = obj.user || obj.owner || {};
    const author = (userObj.username || userObj.full_name || '').trim();
    const authorId = userObj.pk ? String(userObj.pk) : (userObj.id ? String(userObj.id) : '');
    const avatar = cleanIgUrl(
      userObj.hd_profile_pic_url_info?.url ||
      userObj.profile_pic_url_hd ||
      userObj.profile_pic_url ||
      ''
    );

    // Location
    const locationName = obj.location?.name || '';
    let finalDesc = caption;
    if (locationName && !finalDesc.includes(locationName)) {
      finalDesc = finalDesc ? `${finalDesc}\n\n📍 ${locationName}` : `📍 ${locationName}`;
    }

    // Timestamp
    const ts = Number(obj.taken_at || obj.taken_at_timestamp || obj.device_timestamp || 0);
    const tsSeconds = ts > 1e12 ? Math.floor(ts / 1000) : ts;

    // Extract hashtags for metadata
    const hashtags = [];
    const tagMatches = caption.match(/#[\p{L}\p{N}_]+/gu) || [];
    for (const t of tagMatches) {
      const cleanTag = t.slice(1);
      if (cleanTag && !hashtags.includes(cleanTag)) hashtags.push(cleanTag);
    }

    return {
      shortcode,
      pk,
      author,
      authorId,
      avatar,
      desc: finalDesc,
      rawDesc: caption,
      images,
      livePhotos,
      videoUrl,
      isCarousel: hasCarousel || hasSidecar,
      createTimestamp: tsSeconds,
      createTime: formatIgTimestamp(tsSeconds),
      location: locationName,
      hashtags
    };
  }

  function cacheNormalizedPost(norm) {
    if (!norm) return;
    const keys = [norm.shortcode, norm.pk].filter(Boolean);
    for (const key of keys) {
      const existing = window.__IG_POST_CACHE__[key];
      // Prefer richer record (more images, or has caption/author when existing doesn't)
      if (!existing ||
        norm.images.length > existing.images.length ||
        (norm.images.length === existing.images.length && (
          (!existing.desc && norm.desc) ||
          (!existing.author && norm.author) ||
          (!existing.videoUrl && norm.videoUrl)
        ))) {
        window.__IG_POST_CACHE__[key] = norm;
      }
    }
  }

  // ===== 4. Recursively Harvest Media Objects from API / SSR JSON =====
  function harvestIgPayload(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 14) return;

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        harvestIgPayload(obj[i], depth + 1);
      }
      return;
    }

    // Check if this node is itself a media object
    if ((obj.code || obj.shortcode) && (
      obj.image_versions2 || obj.carousel_media || obj.edge_sidecar_to_children ||
      obj.display_url || obj.display_resources || obj.video_versions || obj.video_url
    )) {
      const norm = normalizeIgMedia(obj);
      if (norm) cacheNormalizedPost(norm);
    }

    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = obj[k];
      if (v && typeof v === 'object') {
        harvestIgPayload(v, depth + 1);
      }
    }
  }

  // Scan SSR <script type="application/json"> tags (Polaris / Relay initial payloads)
  function scanSsrJsonScripts() {
    try {
      const scripts = document.querySelectorAll('script[type="application/json"]');
      for (const s of scripts) {
        if (s.dataset.igScanned === '1') continue;
        const text = s.textContent || '';
        if (
          text.includes('image_versions2') ||
          text.includes('carousel_media') ||
          text.includes('edge_sidecar_to_children') ||
          text.includes('shortcode_media') ||
          text.includes('display_resources')
        ) {
          s.dataset.igScanned = '1';
          try {
            const parsed = JSON.parse(text);
            harvestIgPayload(parsed);
          } catch (e) { }
        }
      }
    } catch (e) { }
  }

  scanSsrJsonScripts();

  // ===== 5. Intercept XMLHttpRequest & fetch =====
  function shouldInspectUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    return (
      urlStr.includes('/graphql') ||
      urlStr.includes('/api/v1/media') ||
      urlStr.includes('/api/v1/feed') ||
      urlStr.includes('/api/v1/clips') ||
      urlStr.includes('/api/v1/users') ||
      urlStr.includes('__a=1')
    );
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
          if (shouldInspectUrl(this._igUrl) && this.responseText) {
            const text = this.responseText.replace(/^for\s*\(;;\);\s*/, '');
            const data = JSON.parse(text);
            harvestIgPayload(data);
          }
        } catch (e) { }
      });
      return origSend.apply(this, arguments);
    };

    const origFetch = window.fetch;
    window.fetch = function () {
      const urlArg = arguments[0];
      const urlStr = typeof urlArg === 'string' ? urlArg : (urlArg && urlArg.url ? urlArg.url : '');

      return origFetch.apply(this, arguments).then((response) => {
        try {
          if (shouldInspectUrl(urlStr)) {
            response.clone().text().then((rawText) => {
              try {
                const text = rawText.replace(/^for\s*\(;;\);\s*/, '');
                const data = JSON.parse(text);
                harvestIgPayload(data);
              } catch (e) { }
            }).catch(() => { });
          }
        } catch (e) { }
        return response;
      });
    };
  } catch (err) {
    console.warn('[IG→FB] Interceptor error:', err);
  }

  // Track hovered/clicked article shortcode on feed
  document.addEventListener('mouseover', (e) => {
    try {
      const article = e.target.closest('article');
      if (!article) return;
      const link = article.querySelector('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]');
      if (link && link.getAttribute('href')) {
        const m = link.getAttribute('href').match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
        if (m && m[1]) {
          window.__IG_LAST_ACTIVE_SHORTCODE__ = m[1];
        }
      }
    } catch (err) { }
  }, { passive: true });

  // ===== 6. Detect Active Shortcode (URL, Open Modal, or Viewport Center Article) =====
  function detectTargetShortcode() {
    // 1. Direct URL match: /p/CODE/, /username/p/CODE/, /reel/CODE/, /tv/CODE/
    const urlMatch = window.location.pathname.match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
    if (urlMatch && urlMatch[1]) return urlMatch[1];

    // 2. Open modal dialog
    const dialog = document.querySelector('[role="dialog"]');
    if (dialog) {
      const link = dialog.querySelector('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]');
      if (link && link.getAttribute('href')) {
        const m = link.getAttribute('href').match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
        if (m && m[1]) return m[1];
      }
    }

    // 3. Article closest to center of viewport
    const articles = Array.from(document.querySelectorAll('article'));
    if (articles.length > 0) {
      const centerY = window.innerHeight / 2;
      let bestArticle = null;
      let bestDist = Infinity;
      for (const a of articles) {
        const r = a.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        const mid = (r.top + r.bottom) / 2;
        const dist = Math.abs(mid - centerY);
        if (dist < bestDist) {
          bestDist = dist;
          bestArticle = a;
        }
      }
      if (bestArticle) {
        const link = bestArticle.querySelector('a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]');
        if (link && link.getAttribute('href')) {
          const m = link.getAttribute('href').match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
          if (m && m[1]) return m[1];
        }
      }
    }

    return window.__IG_LAST_ACTIVE_SHORTCODE__ || '';
  }

  // ===== 7. Direct Same-Origin API Fetch Fallback =====
  async function fetchPostByShortcode(shortcode) {
    if (!shortcode) return null;

    const csrfToken = getCookie('csrftoken');
    const commonHeaders = {
      'X-IG-App-ID': IG_APP_ID,
      'X-Requested-With': 'XMLHttpRequest',
      'Accept': '*/*'
    };
    if (csrfToken) commonHeaders['X-CSRFToken'] = csrfToken;

    // Attempt 1: REST API v1 media info (best for full HD carousel_media)
    const mediaId = shortcodeToMediaId(shortcode);
    if (mediaId) {
      try {
        const res = await window.fetch(`/api/v1/media/${mediaId}/info/`, {
          method: 'GET',
          credentials: 'include',
          headers: commonHeaders
        });
        if (res.ok) {
          const json = await res.json();
          harvestIgPayload(json);
          if (window.__IG_POST_CACHE__[shortcode]) return window.__IG_POST_CACHE__[shortcode];
          if (window.__IG_POST_CACHE__[mediaId]) return window.__IG_POST_CACHE__[mediaId];
          if (Array.isArray(json.items) && json.items[0]) {
            const norm = normalizeIgMedia(json.items[0]);
            if (norm) {
              cacheNormalizedPost(norm);
              return norm;
            }
          }
        }
      } catch (e) { }
    }

    // Attempt 2: Polaris web endpoint /p/<shortcode>/?__a=1&__d=dis
    try {
      const res = await window.fetch(`/p/${encodeURIComponent(shortcode)}/?__a=1&__d=dis`, {
        method: 'GET',
        credentials: 'include',
        headers: commonHeaders
      });
      if (res.ok) {
        const json = await res.json();
        harvestIgPayload(json);
        if (window.__IG_POST_CACHE__[shortcode]) return window.__IG_POST_CACHE__[shortcode];
      }
    } catch (e) { }

    return null;
  }

  // ===== 8. Build Standard Extension Payload =====
  function buildExtensionResult(norm, shortcode) {
    if (!norm) return null;
    const isVideoOnly = Boolean(norm.videoUrl) && norm.images.length <= 1 && !norm.isCarousel;
    const postUrl = shortcode
      ? `https://www.instagram.com/p/${shortcode}/`
      : window.location.href;

    return {
      success: norm.images.length > 0 || Boolean(norm.videoUrl),
      platform: 'instagram',
      type: isVideoOnly ? 'video' : 'note',
      title: norm.desc ? (norm.desc.slice(0, 80) + (norm.desc.length > 80 ? '...' : '')) : 'Bài viết Instagram',
      desc: norm.desc || '',
      rawDesc: norm.rawDesc || '',
      images: norm.images || [],
      livePhotos: norm.livePhotos || [],
      videoUrl: norm.videoUrl || '',
      author: norm.author || 'Tác giả Instagram',
      authorId: norm.authorId || '',
      avatar: norm.avatar || '',
      itemId: norm.shortcode || norm.pk || ('ig_' + Date.now()),
      url: postUrl,
      createTime: norm.createTime || 'Gần đây',
      createTimestamp: norm.createTimestamp || 0,
      province: norm.location || '',
      hashtags: norm.hashtags || []
    };
  }

  // ===== 9. Main Extraction Entry Point =====
  async function extractCurrentIgData() {
    scanSsrJsonScripts();

    const shortcode = detectTargetShortcode();
    if (shortcode) {
      // Check cache first
      let cached = window.__IG_POST_CACHE__[shortcode];
      if (!cached) {
        const mediaId = shortcodeToMediaId(shortcode);
        if (mediaId && window.__IG_POST_CACHE__[mediaId]) {
          cached = window.__IG_POST_CACHE__[mediaId];
        }
      }

      if (cached && (cached.images.length > 0 || cached.videoUrl)) {
        return buildExtensionResult(cached, shortcode);
      }

      // Fetch directly from Instagram's same-origin API
      const fetched = await fetchPostByShortcode(shortcode);
      if (fetched && (fetched.images.length > 0 || fetched.videoUrl)) {
        return buildExtensionResult(fetched, shortcode);
      }
    }

    return { success: false, platform: 'instagram', error: 'Chưa tìm thấy dữ liệu API cho bài viết Instagram này.' };
  }

  // ===== 10. Listen for Requests from Content Script =====
  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.type !== 'REQ_EXTRACT_IG') return;

    try {
      const result = await extractCurrentIgData();
      window.postMessage({ type: 'RES_EXTRACT_IG', payload: result }, '*');
    } catch (err) {
      window.postMessage({
        type: 'RES_EXTRACT_IG',
        payload: { success: false, platform: 'instagram', error: err.message }
      }, '*');
    }
  });
})();
