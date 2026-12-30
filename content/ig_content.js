// Content Script injected into instagram.com
// Responsible for: injecting MAIN world extractor, creating floating action button,
// DOM fallback extraction (with srcset & carousel support), and communicating with background / popup
(function () {
  'use strict';

  // ===== 1. Inject MAIN world script to intercept Instagram GraphQL/API & SSR JSON =====
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('content/ig_inject.js');
    s.onload = function () { this.remove(); };
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    console.warn('[IG→FB] Error injecting MAIN script:', e);
  }

  // ===== 2. Helpers: URL & Caption Cleaning =====
  function normalizeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let u = rawUrl.trim();
    if (u.startsWith('//')) u = 'https:' + u;
    if (!u.startsWith('http')) return '';
    return u.replace(/^http:/, 'https:');
  }

  function pickBestUrlFromImg(img) {
    if (!img) return '';
    const srcset = img.getAttribute('srcset') || img.srcset || '';
    if (srcset) {
      let bestUrl = '';
      let bestWidth = -1;
      const parts = srcset.split(',');
      for (const part of parts) {
        const tokens = part.trim().split(/\s+/);
        if (tokens.length === 0 || !tokens[0]) continue;
        const candidateUrl = normalizeUrl(tokens[0]);
        const widthToken = tokens[1] || '';
        const widthMatch = widthToken.match(/^(\d+)w$/i);
        const w = widthMatch ? parseInt(widthMatch[1], 10) : 0;
        if (candidateUrl && w >= bestWidth) {
          bestWidth = w;
          bestUrl = candidateUrl;
        }
      }
      if (bestUrl) return bestUrl;
    }
    return normalizeUrl(img.currentSrc || img.src || img.getAttribute('src') || '');
  }

  function isValidPostImage(img, url) {
    if (!url) return false;
    if (url.includes('static.cdninstagram.com') || url.includes('/rsrc.php/') ||
      url.includes('emoji') || url.startsWith('data:image')) {
      return false;
    }

    const alt = (img.getAttribute('alt') || '').toLowerCase();
    if (alt.includes('profile picture') || alt.includes('ảnh đại diện')) {
      return false;
    }

    // Exclude header avatars
    if (img.closest('header')) return false;

    // Exclude small icons/thumbnails if dimensions are already known
    const rect = img.getBoundingClientRect();
    if (rect.width > 0 && rect.width < 120 && rect.height > 0 && rect.height < 120) {
      return false;
    }
    if (img.naturalWidth > 0 && img.naturalWidth < 150) {
      return false;
    }

    return url.includes('cdninstagram.com') || url.includes('fbcdn.net');
  }

  function stripHashtagsFromText(rawText) {
    if (!rawText || typeof rawText !== 'string') return { clean: '', hashtags: [] };

    const hashtags = [];
    const hashMatches = rawText.match(/[#＃][\p{L}\p{N}_]+/gu) || [];
    for (const tag of hashMatches) {
      const cleanTag = tag.replace(/^[#＃]+/, '').trim();
      if (cleanTag && !hashtags.includes(cleanTag)) {
        hashtags.push(cleanTag);
      }
    }

    const cleaned = rawText
      .replace(/[#＃][\p{L}\p{N}_]+/gu, ' ')
      .replace(/^[ \t]*[•·.\-_|]+[ \t]*$/gm, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n')
      .trim();

    return { clean: cleaned, hashtags };
  }

  // ===== 3. Helper: Find Active Post Container & Shortcode =====
  function findActiveContainer() {
    // Priority 1: Open post modal dialog
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    for (let i = dialogs.length - 1; i >= 0; i--) {
      const d = dialogs[i];
      if (d.querySelector('img, video, article')) {
        return d;
      }
    }

    // Priority 2: Articles on single post page or feed
    const articles = Array.from(document.querySelectorAll('article'));
    if (articles.length === 1) {
      return articles[0];
    }
    if (articles.length > 1) {
      const centerY = window.innerHeight / 2;
      let best = articles[0];
      let bestDist = Infinity;
      for (const a of articles) {
        const r = a.getBoundingClientRect();
        if (r.height === 0) continue;
        const mid = (r.top + r.bottom) / 2;
        const dist = Math.abs(mid - centerY);
        if (dist < bestDist) {
          bestDist = dist;
          best = a;
        }
      }
      return best;
    }

    return document.querySelector('main') || document.body;
  }

  function detectTargetShortcode(container) {
    const pathMatch = window.location.pathname.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
    if (pathMatch) return pathMatch[1];

    if (container) {
      const postLink = container.querySelector('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]');
      if (postLink) {
        const href = postLink.getAttribute('href') || '';
        const m = href.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
        if (m) return m[1];
      }
    }
    return '';
  }

  // ===== 4. DOM-based Fallback Extraction (Handles Single + Carousel) =====
  async function extractFromDom() {
    const container = findActiveContainer();
    const shortcode = detectTargetShortcode(container);

    const images = [];
    const collectImagesFromScope = () => {
      // On single post page without <article>, avoid grabbing "More posts from ..." grid below
      const mediaScope = container.querySelector('ul') ? container : container;
      const imgEls = mediaScope.querySelectorAll('img');
      for (const img of imgEls) {
        // Skip images inside nested grid links ("More posts from ...") when container is <main>
        if (container.tagName === 'MAIN') {
          const parentLink = img.closest('a[href*="/p/"], a[href*="/reel/"]');
          if (parentLink && shortcode && !parentLink.getAttribute('href').includes(shortcode)) {
            continue;
          }
        }
        const bestUrl = pickBestUrlFromImg(img);
        if (isValidPostImage(img, bestUrl) && !images.includes(bestUrl)) {
          images.push(bestUrl);
        }
      }
    };

    collectImagesFromScope();

    // If carousel Next button exists, step through slides to load lazy carousel images
    const findNextBtn = () => container.querySelector(
      'button[aria-label="Next"], button[aria-label="Tiếp"], button[aria-label="Siguiente"], button[aria-label="Suivant"]'
    );
    let nextBtn = findNextBtn();
    let steps = 0;
    while (nextBtn && steps < 20) {
      steps++;
      const prevCount = images.length;
      nextBtn.click();
      await new Promise(r => setTimeout(r, 320));
      collectImagesFromScope();
      nextBtn = findNextBtn();
      if (!nextBtn || (steps > 2 && images.length === prevCount && !nextBtn)) {
        break;
      }
    }

    // Check if there is a direct <video> URL in the container (fallback when API didn't capture)
    let domVideoUrl = '';
    const videoEl = container.querySelector('video');
    if (videoEl) {
      const vSrc = videoEl.currentSrc || videoEl.src || videoEl.querySelector('source')?.src || '';
      if (vSrc && vSrc.startsWith('http') && !vSrc.startsWith('blob:')) {
        domVideoUrl = normalizeUrl(vSrc);
      }
    }

    if (images.length === 0 && !domVideoUrl) {
      return {
        success: false,
        platform: 'instagram',
        error: 'Không tìm thấy ảnh hoặc video trên trang Instagram hiện tại. Hãy mở một bài viết/Reel rồi thử lại.'
      };
    }

    // Author & Avatar
    let author = 'Tác giả Instagram';
    let avatar = '';
    const header = container.querySelector('header');
    if (header) {
      const avatarImg = header.querySelector('img');
      if (avatarImg) {
        avatar = pickBestUrlFromImg(avatarImg);
      }
      const authorLinks = header.querySelectorAll('a[href^="/"]');
      for (const a of authorLinks) {
        const txt = (a.innerText || '').trim();
        if (txt && !txt.includes(' ') && txt.length <= 40) {
          author = txt;
          break;
        }
      }
    } else {
      const firstProfileLink = container.querySelector('a[role="link"][href^="/"]');
      if (firstProfileLink && firstProfileLink.innerText.trim()) {
        author = firstProfileLink.innerText.trim().split('\n')[0];
      }
    }

    // Timestamp
    let createTime = 'Gần đây';
    let createTimestamp = 0;
    const timeEl = container.querySelector('time[datetime]');
    if (timeEl) {
      const iso = timeEl.getAttribute('datetime');
      const parsed = Date.parse(iso);
      if (!Number.isNaN(parsed)) {
        createTimestamp = parsed;
        try {
          createTime = new Date(parsed).toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
          });
        } catch (e) { }
      }
    }

    // Caption
    let rawDesc = '';
    const h1 = container.querySelector('h1');
    if (h1 && h1.innerText.trim()) {
      rawDesc = h1.innerText.trim();
    } else {
      const captionCandidates = container.querySelectorAll('span[dir="auto"]');
      for (const span of captionCandidates) {
        if (span.closest('header') || span.closest('time')) continue;
        const txt = (span.innerText || '').trim();
        if (txt.length > rawDesc.length && txt.length > 10) {
          rawDesc = txt;
        }
      }
    }

    const { clean: descClean, hashtags } = stripHashtagsFromText(rawDesc);
    const postUrl = shortcode
      ? `https://www.instagram.com/p/${shortcode}/`
      : window.location.href;

    return {
      success: true,
      platform: 'instagram',
      type: domVideoUrl ? 'video' : 'note',
      title: descClean ? (descClean.slice(0, 80) + (descClean.length > 80 ? '...' : '')) : `Bài viết Instagram (${author})`,
      desc: descClean,
      rawDesc: rawDesc,
      images: images,
      livePhotos: [],
      videoUrl: domVideoUrl,
      author: author,
      avatar: avatar,
      itemId: shortcode || ('ig_' + Date.now()),
      shortcode: shortcode,
      url: postUrl,
      createTime: createTime,
      createTimestamp: createTimestamp,
      hashtags: hashtags
    };
  }

  // ===== 5. Floating Action Button for Instagram =====
  function createIgFloatingBtn() {
    if (document.getElementById('ig-to-fb-floating-btn')) return;

    const btn = document.createElement('div');
    btn.id = 'ig-to-fb-floating-btn';
    btn.style.cssText = `
      position: fixed;
      bottom: 80px;
      right: 28px;
      z-index: 999999;
      background: linear-gradient(135deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%);
      color: #ffffff;
      padding: 12px 18px;
      border-radius: 30px;
      box-shadow: 0 8px 24px rgba(220, 39, 67, 0.45);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      font-weight: 600;
      transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      border: 1px solid rgba(255, 255, 255, 0.25);
      user-select: none;
    `;
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" style="width:18px;height:18px;fill:currentColor">
        <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/>
      </svg>
      <span>Lấy ảnh / Video IG</span>
    `;

    btn.addEventListener('mouseenter', () => {
      btn.style.transform = 'translateY(-3px) scale(1.03)';
      btn.style.boxShadow = '0 12px 28px rgba(220, 39, 67, 0.65)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.transform = 'none';
      btn.style.boxShadow = '0 8px 24px rgba(220, 39, 67, 0.45)';
    });

    btn.addEventListener('click', async () => {
      const originalHTML = btn.innerHTML;
      btn.style.opacity = '0.7';
      btn.innerHTML = '<span>⏳ Đang quét ảnh IG...</span>';

      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }).catch(() => { });

      try {
        const data = await extractIgData();
        if (data && data.success && (data.images.length > 0 || data.videoUrl)) {
          chrome.storage.local.set({
            currentExtractedData: data,
            lastExtractedAt: Date.now()
          }, () => {
            const countStr = data.type === 'video' && data.videoUrl
              ? `1 video HD${data.videoWidth ? ` (${data.videoWidth}×${data.videoHeight})` : ''}`
              : `${data.images.length} ảnh HD${(data.videos?.length || 0) > 0 ? ` + ${data.videos.length} video` : ''}`;
            showToast(`✅ Đã trích xuất ${countStr} từ Instagram! Dữ liệu đã hiện trong sidebar.`);
          });
        } else {
          showToast(data?.error || '❌ Không tìm thấy ảnh. Hãy mở một bài viết có ảnh trên Instagram.');
        }
      } catch (err) {
        showToast('❌ Lỗi trích xuất Instagram: ' + err.message);
      } finally {
        setTimeout(() => {
          btn.style.opacity = '1';
          btn.innerHTML = originalHTML;
        }, 1200);
      }
    });

    document.body.appendChild(btn);
  }

  // ===== 6. Toast Notification =====
  function showToast(message) {
    let toast = document.getElementById('ig-fb-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'ig-fb-toast';
      toast.style.cssText = `
        position: fixed; top: 20px; right: 20px; z-index: 9999999;
        background: rgba(15, 23, 42, 0.94); backdrop-filter: blur(12px);
        color: #f8fafc; padding: 14px 20px; border-radius: 12px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 14px; line-height: 1.4;
        box-shadow: 0 8px 32px rgba(0,0,0,0.45);
        border: 1px solid rgba(255,255,255,0.15);
        transform: translateX(120%); transition: transform 0.35s cubic-bezier(0.4,0,0.2,1);
        max-width: 400px;
      `;
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.transform = 'translateX(0)';

    setTimeout(() => {
      toast.style.transform = 'translateX(120%)';
    }, 4500);
  }

  // ===== 7. Request Data from MAIN World (ig_inject.js) =====
  function requestMainWorldData(shortcode) {
    return new Promise((resolve) => {
      const handler = (event) => {
        if (!event.data || event.data.type !== 'RES_EXTRACT_IG') return;
        window.removeEventListener('message', handler);
        clearTimeout(timer);
        resolve(event.data.payload);
      };
      window.addEventListener('message', handler);

      const timer = setTimeout(() => {
        window.removeEventListener('message', handler);
        resolve(null);
      }, 2500);

      window.postMessage({ type: 'REQ_EXTRACT_IG', shortcode: shortcode || '' }, '*');
    });
  }

  // ===== 8. Master Extractor =====
  async function extractIgData() {
    const container = findActiveContainer();
    const shortcode = detectTargetShortcode(container);

    // Priority 1: MAIN world GraphQL/REST/SSR cache
    try {
      const mainData = await requestMainWorldData(shortcode);
      if (mainData && mainData.success && (mainData.images.length > 0 || mainData.videoUrl)) {
        return mainData;
      }
    } catch (e) {
      console.warn('[IG→FB] Main world extraction warning:', e);
    }

    // Priority 2: DOM fallback (with srcset & carousel stepping)
    return extractFromDom();
  }

  // ===== 9. Listen for Messages from Popup / Background =====
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'BACKGROUND_DOWNLOAD_PROGRESS') {
      const info = request.payload;
      showToast(`⏳ Đang tải ảnh Instagram ${info.current}/${info.total} ở chế độ nền...`);
      return;
    }

    if (request.type === 'BACKGROUND_DOWNLOAD_COMPLETE') {
      const post = request.payload?.postRecord;
      showToast(`🎉 Đã tải xong ${post?.images?.length || 0} ảnh Instagram vào kho Offline!`);
      return;
    }

    if (request.type === 'GET_CURRENT_PAGE_MEDIA') {
      extractIgData()
        .then(result => sendResponse(result))
        .catch(err => sendResponse({ success: false, platform: 'instagram', error: err.message }));
      return true;
    }
  });

  // ===== 10. Init Floating Button & SPA Observer =====
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createIgFloatingBtn);
  } else {
    createIgFloatingBtn();
  }

  const observer = new MutationObserver(() => {
    if (document.body && !document.getElementById('ig-to-fb-floating-btn')) {
      createIgFloatingBtn();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: false });
  }
})();
