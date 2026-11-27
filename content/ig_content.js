// Content Script injected into instagram.com
// Responsible for: injecting MAIN world extractor, creating floating action button,
// DOM fallback extraction, and communicating with background / popup
(function () {
  'use strict';

  // ===== 1. Inject MAIN world script to intercept Instagram API & SSR state =====
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('content/ig_inject.js');
    s.onload = function () { this.remove(); };
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    console.warn('[IG→FB] Error injecting MAIN script:', e);
  }

  // ===== 2. Helper: Pick highest resolution URL from <img> srcset or src =====
  function pickBestDomImageUrl(imgEl) {
    if (!imgEl) return '';

    let bestUrl = '';
    let bestWidth = 0;

    const srcset = imgEl.getAttribute('srcset') || '';
    if (srcset) {
      const parts = srcset.split(',');
      for (const part of parts) {
        const trimmed = part.trim();
        const spaceIdx = trimmed.lastIndexOf(' ');
        if (spaceIdx > 0) {
          const u = trimmed.slice(0, spaceIdx).trim();
          const descriptor = trimmed.slice(spaceIdx + 1).trim();
          const w = parseInt(descriptor, 10) || 0;
          if (u.startsWith('http') && w >= bestWidth) {
            bestWidth = w;
            bestUrl = u;
          }
        }
      }
    }

    if (!bestUrl) {
      bestUrl = imgEl.currentSrc || imgEl.src || '';
    }

    if (!bestUrl || !bestUrl.startsWith('http')) return '';
    return bestUrl.replace(/^http:/, 'https:');
  }

  function isLikelyPostImage(imgEl, url) {
    if (!url) return false;
    const isIgCdn = url.includes('cdninstagram.com') || url.includes('fbcdn.net');
    if (!isIgCdn) return false;

    const alt = (imgEl.getAttribute('alt') || '').toLowerCase();
    if (
      alt.includes('profile picture') ||
      alt.includes('ảnh đại diện') ||
      alt.includes('avatar')
    ) {
      return false;
    }

    // Filter out tiny avatars / icons
    if (url.includes('s150x150') || url.includes('44x44') || url.includes('t51.2885-19')) {
      return false;
    }

    const rect = imgEl.getBoundingClientRect();
    const natW = imgEl.naturalWidth || 0;
    const natH = imgEl.naturalHeight || 0;
    if ((natW > 0 && natW < 200) || (natH > 0 && natH < 200)) return false;
    if (rect.width > 0 && rect.width < 120) return false;

    return true;
  }

  // ===== 3. DOM-based Extraction Fallback =====
  function extractFromDom() {
    const dialog = document.querySelector('[role="dialog"]');
    let scope = dialog;

    if (!scope) {
      const articles = Array.from(document.querySelectorAll('article'));
      if (articles.length === 1) {
        scope = articles[0];
      } else if (articles.length > 1) {
        const centerY = window.innerHeight / 2;
        let bestDist = Infinity;
        for (const a of articles) {
          const r = a.getBoundingClientRect();
          if (r.bottom < 0 || r.top > window.innerHeight) continue;
          const dist = Math.abs((r.top + r.bottom) / 2 - centerY);
          if (dist < bestDist) {
            bestDist = dist;
            scope = a;
          }
        }
      }
    }

    if (!scope) {
      scope = document.querySelector('main') || document.body;
    }

    const images = [];
    const imgEls = scope.querySelectorAll('img');
    for (const img of imgEls) {
      const url = pickBestDomImageUrl(img);
      if (isLikelyPostImage(img, url) && !images.includes(url)) {
        images.push(url);
      }
    }

    if (images.length === 0) {
      return {
        success: false,
        platform: 'instagram',
        error: 'Không tìm thấy ảnh trên trang Instagram hiện tại. Hãy mở chi tiết bài viết (click vào bài post) rồi thử lại!'
      };
    }

    // Author
    let author = 'Tác giả Instagram';
    const headerLink = scope.querySelector('header a[href^="/"]');
    if (headerLink) {
      const text = headerLink.innerText.trim();
      if (text) author = text;
    } else {
      const urlUserMatch = window.location.pathname.match(/^\/([A-Za-z0-9._]+)\/(?:p|reel)\//);
      if (urlUserMatch) author = urlUserMatch[1];
    }

    // Avatar
    let avatar = '';
    const headerImg = scope.querySelector('header img');
    if (headerImg) {
      avatar = headerImg.currentSrc || headerImg.src || '';
    }

    // Caption
    let desc = '';
    const captionEl = scope.querySelector('h1') || scope.querySelector('ul li span[dir="auto"]');
    if (captionEl) {
      desc = captionEl.innerText.trim();
    }

    // Time
    let createTime = 'Gần đây';
    let createTimestamp = 0;
    const timeEl = scope.querySelector('time[datetime]');
    if (timeEl) {
      const dt = timeEl.getAttribute('datetime');
      if (dt) {
        const d = new Date(dt);
        if (!Number.isNaN(d.getTime())) {
          createTimestamp = Math.floor(d.getTime() / 1000);
          createTime = d.toLocaleString('vi-VN', {
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit'
          });
        }
      }
    }

    // Shortcode / ID
    let itemId = 'ig_' + Date.now();
    const urlMatch = window.location.pathname.match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
    if (urlMatch && urlMatch[1]) {
      itemId = urlMatch[1];
    } else {
      const postLink = scope.querySelector('a[href*="/p/"], a[href*="/reel/"]');
      if (postLink && postLink.getAttribute('href')) {
        const m = postLink.getAttribute('href').match(/\/(?:p|reel)\/([A-Za-z0-9_-]+)/);
        if (m && m[1]) itemId = m[1];
      }
    }

    return {
      success: true,
      platform: 'instagram',
      type: 'note',
      title: desc ? (desc.slice(0, 80) + (desc.length > 80 ? '...' : '')) : 'Bài viết Instagram',
      desc: desc,
      rawDesc: desc,
      images: images,
      livePhotos: [],
      videoUrl: '',
      author: author,
      avatar: avatar,
      itemId: itemId,
      url: window.location.href,
      createTime: createTime,
      createTimestamp: createTimestamp,
      hashtags: []
    };
  }

  // ===== 4. Floating Action Button for Instagram =====
  function createIgFloatingBtn() {
    if (!document.body || document.getElementById('ig-to-fb-floating-btn')) return;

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
      <span>Lấy ảnh Instagram sang FB</span>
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
      btn.innerHTML = '<span>⏳ Đang quét ảnh Instagram...</span>';

      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }).catch(() => { });

      try {
        const data = await extractIgData();
        if (data && data.success && (data.images.length > 0 || data.videoUrl)) {
          chrome.storage.local.set({
            currentExtractedData: data,
            lastExtractedAt: Date.now()
          }, () => {
            const countStr = data.images.length > 0 ? `${data.images.length} ảnh HD` : '1 video';
            showToast(`✅ Đã trích xuất ${countStr} từ Instagram! Dữ liệu đã hiện trong sidebar.`);
          });
        } else {
          showToast(data?.error || '❌ Không tìm thấy ảnh. Hãy mở chi tiết bài viết trên Instagram rồi thử lại.');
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

  // ===== 5. Toast Notification =====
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

  // ===== 6. Request Data from MAIN World (ig_inject.js) =====
  function requestMainWorldData() {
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
      }, 4000);

      window.postMessage({ type: 'REQ_EXTRACT_IG' }, '*');
    });
  }

  // ===== 7. Master Extractor =====
  async function extractIgData() {
    // Priority 1: MAIN world (cached GraphQL/REST API, SSR JSON, and direct /api/v1/media/<id>/info/)
    try {
      const mainData = await requestMainWorldData();
      if (mainData && mainData.success && (mainData.images.length > 0 || mainData.videoUrl)) {
        return mainData;
      }
    } catch (e) {
      console.warn('[IG→FB] Main world extraction warning:', e);
    }

    // Priority 2: DOM fallback
    return extractFromDom();
  }

  // ===== 8. Listen for Messages from Popup / Background =====
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'BACKGROUND_DOWNLOAD_PROGRESS') {
      const info = request.payload;
      showToast(`⏳ Đang tải ảnh Instagram ${info.current}/${info.total} ở chế độ nền... Bạn chuyển tab thoải mái!`);
      return;
    }

    if (request.type === 'BACKGROUND_DOWNLOAD_COMPLETE') {
      const count = request.payload?.count || request.payload?.postRecord?.images?.length || 0;
      showToast(`🎉 Đã tải xong ${count} ảnh Instagram vào kho Offline!`);
      return;
    }

    if (request.type === 'GET_CURRENT_PAGE_MEDIA') {
      extractIgData()
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ success: false, platform: 'instagram', error: err.message }));
      return true;
    }
  });

  // ===== 9. Init Floating Button & Re-create on SPA Navigation =====
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createIgFloatingBtn);
  } else {
    createIgFloatingBtn();
  }

  const observer = new MutationObserver(() => {
    if (!document.getElementById('ig-to-fb-floating-btn')) {
      createIgFloatingBtn();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: false });
  }
})();
