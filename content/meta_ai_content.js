// Content Script injected into meta.ai
// Supports <img>, <canvas>, and CSS background-image outputs; converts blob: URLs safely;
// uses a viewport-level hover toolbar (immune to Meta AI click-interceptor overlays);
// and extracts clean watermark-free images to Offline Studio.
(function () {
  'use strict';

  // ===== 1. Inject MAIN world script =====
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('content/meta_ai_inject.js');
    s.onload = function () { this.remove(); };
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    console.warn('[MetaAI] Error injecting MAIN script:', e);
  }

  // ===== 2. Helpers =====
  function pickBestSrc(img) {
    if (!img) return '';
    const srcset = img.getAttribute('srcset') || img.srcset || '';
    if (srcset) {
      let bestUrl = '';
      let bestW = -1;
      for (const part of srcset.split(',')) {
        const tokens = part.trim().split(/\s+/);
        if (!tokens[0]) continue;
        const wMatch = (tokens[1] || '').match(/^(\d+)w$/i);
        const w = wMatch ? parseInt(wMatch[1], 10) : 0;
        if (w >= bestW) {
          bestW = w;
          bestUrl = tokens[0];
        }
      }
      if (bestUrl && bestUrl.startsWith('http')) return bestUrl.replace(/^http:/, 'https:');
    }
    const raw = img.currentSrc || img.src || img.getAttribute('src') || '';
    if (!raw) return '';
    if (raw.startsWith('blob:') || raw.startsWith('data:image/')) return raw;
    if (raw.startsWith('//')) return 'https:' + raw;
    if (raw.startsWith('http')) return raw.replace(/^http:/, 'https:');
    return '';
  }

  function isCircularAvatar(el, rect) {
    if (!el) return false;
    if (rect.width <= 80 && rect.height <= 80) return true;
    const alt = (el.getAttribute?.('alt') || '').toLowerCase();
    if (alt.includes('avatar') || alt.includes('profile picture')) return true;
    const st = window.getComputedStyle(el);
    if (st.borderRadius === '50%' || st.borderRadius === '9999px') {
      if (rect.width < 120 && rect.height < 120) return true;
    }
    return false;
  }

  function isGeneratedImageElement(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 110 || rect.height < 110) return false;
    if (isCircularAvatar(el, rect)) return false;

    if (el.tagName === 'IMG') {
      const src = pickBestSrc(el);
      if (!src) return false;
      const lower = src.toLowerCase();
      if (lower.includes('static.xx.fbcdn.net') || lower.includes('/rsrc.php/') ||
          lower.includes('emoji') || lower.includes('.svg')) {
        return false;
      }
      return true;
    }

    if (el.tagName === 'CANVAS') {
      return el.width >= 200 && el.height >= 200;
    }

    return false;
  }

  function extractBgImageUrl(el) {
    const bg = window.getComputedStyle(el).backgroundImage;
    if (!bg || bg === 'none' || !bg.includes('url(')) return '';
    const m = bg.match(/url\(["']?(https?:\/\/[^"')]+|blob:[^"')]+|data:image\/[^"')]+)["']?\)/i);
    if (!m || !m[1]) return '';
    const u = m[1];
    const lower = u.toLowerCase();
    if (lower.includes('static.xx.fbcdn.net') || lower.includes('/rsrc.php/') || lower.includes('emoji') || lower.includes('.svg')) {
      return '';
    }
    return u;
  }

  // Convert blob: URL to data:image/jpeg inside page origin so popup/background can use it
  function blobUrlToDataUrl(blobUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          const ctx = canvas.getContext('2d', { alpha: false });
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/jpeg', 0.94));
        } catch (_) {
          resolve('');
        }
      };
      img.onerror = () => resolve('');
      img.src = blobUrl;
    });
  }

  function showToast(message) {
    let toast = document.getElementById('meta-ai-clean-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'meta-ai-clean-toast';
      toast.style.cssText = `
        position: fixed; top: 20px; right: 20px; z-index: 2147483647;
        background: rgba(15, 23, 42, 0.94); color: #f8fafc;
        padding: 12px 18px; border-radius: 12px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px; line-height: 1.4;
        box-shadow: 0 8px 28px rgba(0,0,0,0.4);
        border: 1px solid rgba(255,255,255,0.15);
        transform: translateX(130%); transition: transform 0.25s ease;
        max-width: 380px;
      `;
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.transform = 'translateX(0)';
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.style.transform = 'translateX(130%)';
    }, 3500);
  }

  // ===== 3. Direct 1-Click Clean Download =====
  function downloadDataUrlDirectly(dataUrl, filename, cropBottomPercent = 0) {
    const img = new Image();
    img.onload = () => {
      try {
        const sw = img.naturalWidth || img.width;
        const sh = img.naturalHeight || img.height;
        const cropH = Math.max(1, Math.round(sh * (1 - cropBottomPercent / 100)));
        const canvas = document.createElement('canvas');
        canvas.width = sw;
        canvas.height = cropH;
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, sw, cropH);
        ctx.drawImage(img, 0, 0, sw, cropH, 0, 0, sw, cropH);
        const out = canvas.toDataURL('image/jpeg', 0.94);
        const a = document.createElement('a');
        a.href = out;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showToast(cropBottomPercent > 0
          ? `✅ Đã tải ảnh sạch (cắt ${cropBottomPercent}% logo Meta AI & xóa metadata)!`
          : '✅ Đã tải ảnh gốc sạch (không gắn logo Meta AI)!');
      } catch (err) {
        showToast('❌ Lỗi xử lý ảnh: ' + err.message);
      }
    };
    img.src = dataUrl;
  }

  function triggerCleanDownload(targetElOrUrl, cropBottomPercent = 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const suffix = cropBottomPercent > 0 ? '_clean_cropped' : '_clean';
    const filename = `meta_ai_${stamp}${suffix}.jpg`;

    if (targetElOrUrl && targetElOrUrl.tagName === 'CANVAS') {
      try {
        const dataUrl = targetElOrUrl.toDataURL('image/jpeg', 0.94);
        downloadDataUrlDirectly(dataUrl, filename, cropBottomPercent);
      } catch (err) {
        showToast('❌ Không thể đọc canvas: ' + err.message);
      }
      return;
    }

    const imgUrl = typeof targetElOrUrl === 'string' ? targetElOrUrl : pickBestSrc(targetElOrUrl);
    if (!imgUrl) {
      showToast('❌ Không tìm thấy URL ảnh.');
      return;
    }

    if (imgUrl.startsWith('blob:') || imgUrl.startsWith('data:image/')) {
      downloadDataUrlDirectly(imgUrl, filename, cropBottomPercent);
      return;
    }

    showToast('⏳ Đang tải ảnh sạch không logo Meta AI...');
    chrome.runtime.sendMessage({
      type: 'DOWNLOAD_IMAGE',
      url: imgUrl,
      filename,
      cleanJpg: true,
      cropBottomPercent
    }, (res) => {
      if (chrome.runtime.lastError || !res?.success) {
        showToast('❌ Không tải được ảnh: ' + (res?.error || chrome.runtime.lastError?.message || 'Lỗi mạng'));
      } else {
        showToast(cropBottomPercent > 0
          ? `✅ Đã tải ảnh sạch (cắt ${cropBottomPercent}% logo Meta AI & xóa metadata)!`
          : '✅ Đã tải ảnh gốc sạch (không gắn logo Meta AI)!');
      }
    });
  }

  // ===== 4. Viewport-Level Hover Toolbar (Immune to Meta AI Overlays) =====
  let hoverBar = null;
  let hoveredTarget = null;
  let hideHoverTimer = null;

  function ensureHoverBar() {
    if (hoverBar && document.body.contains(hoverBar)) return hoverBar;
    hoverBar = document.createElement('div');
    hoverBar.id = 'meta-ai-hover-bar';
    hoverBar.style.cssText = `
      position: fixed; z-index: 2147483647; display: none; gap: 5px;
      pointer-events: auto;
    `;

    const btnClean = document.createElement('button');
    btnClean.type = 'button';
    btnClean.textContent = '⬇ Tải sạch';
    btnClean.title = 'Tải ảnh gốc trực tiếp (bỏ qua nút tải gắn chữ Meta AI)';
    btnClean.style.cssText = `
      background: rgba(15, 23, 42, 0.92); color: #fff; border: 1px solid rgba(255,255,255,0.25);
      border-radius: 99px; padding: 6px 11px; font-size: 11px; font-weight: 600;
      cursor: pointer; box-shadow: 0 4px 12px rgba(0,0,0,0.35);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    `;

    const btnCrop = document.createElement('button');
    btnCrop.type = 'button';
    btnCrop.textContent = '✂️ Cắt logo (6%)';
    btnCrop.title = 'Tải ảnh sạch và tự cắt bỏ 6% mép dưới chứa chữ Meta AI';
    btnCrop.style.cssText = `
      background: linear-gradient(135deg, #2563eb, #7c3aed); color: #fff; border: none;
      border-radius: 99px; padding: 6px 11px; font-size: 11px; font-weight: 600;
      cursor: pointer; box-shadow: 0 4px 12px rgba(37,99,235,0.4);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    `;

    btnClean.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (hoveredTarget) triggerCleanDownload(hoveredTarget, 0);
    });
    btnCrop.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (hoveredTarget) triggerCleanDownload(hoveredTarget, 6);
    });

    hoverBar.addEventListener('mouseenter', () => clearTimeout(hideHoverTimer));
    hoverBar.addEventListener('mouseleave', () => {
      hideHoverTimer = setTimeout(() => { hoverBar.style.display = 'none'; }, 180);
    });

    hoverBar.appendChild(btnClean);
    hoverBar.appendChild(btnCrop);
    document.body.appendChild(hoverBar);
    return hoverBar;
  }

  function findGeneratedTargetAtPoint(x, y) {
    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) {
      if (el.id === 'meta-ai-hover-bar' || el.closest('#meta-ai-hover-bar')) return 'KEEP';
      if (isGeneratedImageElement(el)) return el;
    }
    // Fallback: check bounding rects of all generated images/canvases (in case overlay has pointer-events)
    const candidates = document.querySelectorAll('img, canvas');
    for (let i = candidates.length - 1; i >= 0; i--) {
      const el = candidates[i];
      if (!isGeneratedImageElement(el)) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        return el;
      }
    }
    return null;
  }

  let moveRaf = 0;
  document.addEventListener('mousemove', (e) => {
    if (moveRaf) return;
    moveRaf = requestAnimationFrame(() => {
      moveRaf = 0;
      const found = findGeneratedTargetAtPoint(e.clientX, e.clientY);
      if (found === 'KEEP') {
        clearTimeout(hideHoverTimer);
        return;
      }
      const bar = ensureHoverBar();
      if (found) {
        clearTimeout(hideHoverTimer);
        hoveredTarget = found;
        const r = found.getBoundingClientRect();
        bar.style.display = 'flex';
        const top = Math.max(8, Math.min(window.innerHeight - 40, r.top + 8));
        const left = Math.max(8, Math.min(window.innerWidth - 220, r.right - 210));
        bar.style.top = `${top}px`;
        bar.style.left = `${left}px`;
      } else {
        hideHoverTimer = setTimeout(() => {
          if (hoverBar) hoverBar.style.display = 'none';
        }, 200);
      }
    });
  }, { passive: true });

  // ===== 5. Extract Images for Sidebar / Offline Studio =====
  function requestMainWorldData() {
    return new Promise((resolve) => {
      const handler = (event) => {
        if (!event.data || event.data.type !== 'RES_EXTRACT_META_AI') return;
        window.removeEventListener('message', handler);
        clearTimeout(timer);
        resolve(event.data.payload);
      };
      window.addEventListener('message', handler);
      const timer = setTimeout(() => {
        window.removeEventListener('message', handler);
        resolve(null);
      }, 1200);
      window.postMessage({ type: 'REQ_EXTRACT_META_AI' }, '*');
    });
  }

  async function collectImagesFromScope(scope) {
    const scored = [];
    // 1. <img> and <canvas> — sort by largest visible area first so the main output image is always #1!
    const mediaEls = Array.from(scope.querySelectorAll('img, canvas'));
    for (const el of mediaEls) {
      if (!isGeneratedImageElement(el)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      let url = '';
      if (el.tagName === 'CANVAS') {
        try { url = el.toDataURL('image/jpeg', 0.94); } catch (_) {}
      } else {
        url = pickBestSrc(el);
        if (url.startsWith('blob:')) {
          url = await blobUrlToDataUrl(url);
        }
      }
      if (url) scored.push({ url, area });
    }

    // 2. CSS background-image fallback
    if (scored.length === 0) {
      const divs = scope.querySelectorAll('div, span, a');
      for (const el of divs) {
        const r = el.getBoundingClientRect();
        if (r.width < 140 || r.height < 140) continue;
        let url = extractBgImageUrl(el);
        if (!url) continue;
        if (url.startsWith('blob:')) url = await blobUrlToDataUrl(url);
        if (url) scored.push({ url, area: r.width * r.height });
      }
    }

    scored.sort((a, b) => b.area - a.area);
    const out = [];
    for (const item of scored) {
      if (!out.includes(item.url)) out.push(item.url);
    }
    return out;
  }

  async function extractMetaAiData() {
    let images = [];

    // Priority 1: Open dialog/lightbox with generated images
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(d => {
      const r = d.getBoundingClientRect();
      return r.width > 200 && r.height > 200;
    });
    for (let i = dialogs.length - 1; i >= 0; i--) {
      const found = await collectImagesFromScope(dialogs[i]);
      if (found.length > 0) {
        images = found;
        break;
      }
    }

    // Priority 2: All generated images visible in main document
    if (images.length === 0) {
      images = await collectImagesFromScope(document);
    }

    // Priority 3: Intercepted GraphQL cache from MAIN world
    let promptText = '';
    try {
      const mainData = await requestMainWorldData();
      if (mainData?.prompt) promptText = mainData.prompt;
      if (images.length === 0 && Array.isArray(mainData?.images)) {
        for (const u of mainData.images) {
          if (u && !images.includes(u)) images.push(u);
        }
      }
    } catch (_) {}

    if (images.length === 0) {
      return {
        success: false,
        platform: 'meta_ai',
        error: 'Không tìm thấy ảnh đầu ra trên trang Meta AI hiện tại. Hãy đợi ảnh tạo xong hoàn toàn hoặc bấm mở lớn ảnh rồi thử lại.'
      };
    }

    return {
      success: true,
      platform: 'meta_ai',
      type: 'note',
      title: promptText ? promptText.slice(0, 80) : 'Ảnh Meta AI',
      desc: promptText || 'Ảnh tạo từ Meta AI',
      images,
      livePhotos: [],
      videoUrl: '',
      author: 'Meta AI',
      avatar: '',
      itemId: 'meta_ai_' + Date.now(),
      url: window.location.href,
      createTime: new Date().toLocaleString('vi-VN'),
      createTimestamp: Date.now(),
      hashtags: []
    };
  }

  // ===== 6. Floating Action Button =====
  function createFloatingBtn() {
    if (document.getElementById('meta-ai-to-studio-btn')) return;

    const btn = document.createElement('div');
    btn.id = 'meta-ai-to-studio-btn';
    btn.style.cssText = `
      position: fixed; bottom: 80px; right: 24px; z-index: 2147483646;
      background: linear-gradient(135deg, #0082fb 0%, #6366f1 55%, #a855f7 100%);
      color: #ffffff; padding: 11px 16px; border-radius: 30px;
      box-shadow: 0 8px 24px rgba(0, 130, 251, 0.4);
      cursor: pointer; display: flex; align-items: center; gap: 8px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px; font-weight: 600;
      transition: transform 0.2s ease, box-shadow 0.2s ease;
      border: 1px solid rgba(255,255,255,0.25); user-select: none;
    `;
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" style="width:17px;height:17px;fill:currentColor">
        <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/>
      </svg>
      <span>Lấy ảnh Meta AI (không logo)</span>
    `;

    btn.addEventListener('mouseenter', () => { btn.style.transform = 'translateY(-2px) scale(1.02)'; });
    btn.addEventListener('mouseleave', () => { btn.style.transform = 'none'; });

    btn.addEventListener('click', async () => {
      const orig = btn.innerHTML;
      btn.style.opacity = '0.7';
      btn.innerHTML = '<span>⏳ Đang quét ảnh Meta AI...</span>';
      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }).catch(() => {});

      try {
        const data = await extractMetaAiData();
        if (data && data.success && data.images.length > 0) {
          chrome.storage.local.set({
            currentExtractedData: data,
            lastExtractedAt: Date.now()
          }, () => {
            showToast(`✅ Đã lấy ${data.images.length} ảnh từ Meta AI! Bạn có thể lưu sạch không logo trong sidebar.`);
          });
        } else {
          showToast(data?.error || '❌ Không tìm thấy ảnh Meta AI trên trang.');
        }
      } catch (err) {
        showToast('❌ Lỗi: ' + err.message);
      } finally {
        setTimeout(() => {
          btn.style.opacity = '1';
          btn.innerHTML = orig;
        }, 1000);
      }
    });

    document.body.appendChild(btn);
  }

  // ===== 7. Message Listener =====
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'GET_CURRENT_PAGE_MEDIA') {
      extractMetaAiData()
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ success: false, platform: 'meta_ai', error: err.message }));
      return true;
    }
  });

  // ===== 8. Init & Observer =====
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createFloatingBtn);
  } else {
    createFloatingBtn();
  }

  const observer = new MutationObserver(() => {
    if (document.body && !document.getElementById('meta-ai-to-studio-btn')) {
      createFloatingBtn();
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: false });
  }
})();
