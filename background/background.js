// Background Service Worker (Manifest V3)
// Core responsibility: Handle image downloading with correct headers,
// background post processing, and cross-origin fetching

try {
  importScripts('../lib/db.js');
} catch (e) {
  console.warn('[Background] Cannot load db.js in worker:', e);
}

// Open the extension as a persistent browser side panel when its toolbar
// icon is clicked. Chrome/Edge lets the user choose whether panels sit on
// the left or right side of the browser window.
if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.warn('[Douyin→FB] Cannot configure side panel:', error));
}

// ============ IN-MEMORY DIAGNOSTIC LOG BUFFER ============
globalThis.__DIAGNOSTIC_LOGS__ = globalThis.__DIAGNOSTIC_LOGS__ || [];

function addDiagLog(tag, message, details = null) {
  const time = new Date().toLocaleTimeString('vi-VN');
  const entry = { time, tag, message, details };
  globalThis.__DIAGNOSTIC_LOGS__.push(entry);
  if (globalThis.__DIAGNOSTIC_LOGS__.length > 80) {
    globalThis.__DIAGNOSTIC_LOGS__.shift();
  }
  if (details) {
    console.log(`[${time}][${tag}] ${message}`, details);
  } else {
    console.log(`[${time}][${tag}] ${message}`);
  }
}

// ============ IMAGE DOWNLOAD WITH CORRECT HEADERS ============
// Douyin CDN (douyinpic.com) and RedNote CDN (xhscdn.com)
// require correct Referer and headers or block hotlinks.
// We use fetch() from the background service worker with host_permissions.

async function fetchImageAsBlob(imageUrl) {
  let url = (imageUrl || '').trim();
  if (url.startsWith('//')) url = 'https:' + url;
  if (!url.startsWith('http')) url = 'https:' + url;
  url = url.replace(/^http:/, 'https:');

  const isVk = url.includes('userapi.com') ||
               url.includes('vkuserphoto.ru') ||
               url.includes('vk.com') ||
               url.includes('vk.ru') ||
               url.includes('mycdn.me') ||
               url.includes('okcdn.ru');

  const isXhs = url.includes('xhscdn.com') ||
                url.includes('rednotecdn.com') ||
                url.includes('xiaohongshu.com') ||
                url.includes('xhslink.com') ||
                url.includes('rednote.com');

  const isWeibo = url.includes('sinaimg.cn') ||
                  url.includes('weibocdn.com') ||
                  url.includes('weibo.com') ||
                  url.includes('weibo.cn');

  const isMetaAi = url.includes('meta.ai');

  const isInstagram = !isMetaAi && (
                      url.includes('cdninstagram.com') ||
                      url.includes('fbcdn.net') ||
                      url.includes('instagram.com'));

  const platformName = isXhs ? 'RedNote' : isVk ? 'VK' : isWeibo ? 'Weibo' : isMetaAi ? 'Meta AI' : isInstagram ? 'Instagram' : 'Douyin';
  addDiagLog('Fetch', `Bắt đầu nạp ảnh: ${url.substring(0, 75)} (Platform: ${platformName})`);

  // Build list of candidate URLs
  const candidates = [];
  if (isXhs) {
    // Priority 1: The original signed URL (vital for rednotecdn.com / xhscdn token verification)
    if (!url.includes('ci.xiaohongshu.com') && !url.includes('sns-img-hw.xhscdn.com/1040g')) {
      if (!candidates.includes(url)) candidates.push(url);
      const cleanRaw = url.split('!')[0];
      if (cleanRaw !== url && !candidates.includes(cleanRaw)) candidates.push(cleanRaw);
    }

    // Priority 2: Direct CDN nodes if traceId exists
    const traceMatch = url.match(/(1040g[0-9a-zA-Z]+)/) || url.match(/\/([a-zA-Z0-9_-]{24,50})(?:!|\?|$)/);
    const traceId = traceMatch ? traceMatch[1] : '';
    if (traceId) {
      const hw = `https://sns-img-hw.xhscdn.com/${traceId}`;
      const bd = `https://sns-img-bd.xhscdn.com/${traceId}`;
      const qc = `https://sns-img-qc.xhscdn.com/${traceId}`;
      if (!candidates.includes(hw)) candidates.push(hw);
      if (!candidates.includes(bd)) candidates.push(bd);
      if (!candidates.includes(qc)) candidates.push(qc);
    }
  } else if (isWeibo) {
    // Check if sinaimg.cn or weibocdn.com with size directory: /size/pid.ext
    const match = url.match(/(?:sinaimg\.cn|weibocdn\.com)\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+(\.[a-zA-Z0-9]+)?)/i);
    if (match) {
      const hostMatch = url.match(/https?:\/\/([^/]+)/);
      const host = hostMatch ? hostMatch[1] : 'wx1.sinaimg.cn';
      const pid = match[2];
      const originalCandidate = `https://${host}/original/${pid}`;
      const largeCandidate = `https://${host}/large/${pid}`;
      const mw2000Candidate = `https://${host}/mw2000/${pid}`;
      const mw690Candidate = `https://${host}/mw690/${pid}`;
      if (!candidates.includes(originalCandidate)) candidates.push(originalCandidate);
      if (!candidates.includes(largeCandidate)) candidates.push(largeCandidate);
      if (!candidates.includes(mw2000Candidate)) candidates.push(mw2000Candidate);
      if (!candidates.includes(mw690Candidate)) candidates.push(mw690Candidate);
      if (!candidates.includes(url)) candidates.push(url);
    } else {
      candidates.push(url);
    }
  } else {
    candidates.push(url);
  }

  addDiagLog('Fetch', `Danh sách ${candidates.length} candidate URLs: ${candidates.map(c => c.split('?')[0].slice(-30)).join(' | ')}`);

  let lastError = null;
  const attempts = [];

  for (let i = 0; i < candidates.length; i++) {
    const targetUrl = candidates[i];
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    try {
      addDiagLog('Fetch-Try', `Thử candidate #${i + 1}/${candidates.length}: ${targetUrl.substring(0, 65)}`);
      const fetchHeaders = {
        'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
      };
      if (isWeibo) {
        fetchHeaders['Referer'] = 'https://weibo.com/';
      } else if (isInstagram) {
        fetchHeaders['Referer'] = 'https://www.instagram.com/';
      }
      const response = await fetch(targetUrl, {
        method: 'GET',
        headers: fetchHeaders,
        signal: controller.signal,
        credentials: 'omit'
      });
      clearTimeout(timeoutId);

      const contentType = response.headers.get('Content-Type') || '';
      if (response.ok) {
        const blob = await response.blob();
        attempts.push(`[#${i + 1}] HTTP ${response.status} (${blob.size}B, ${contentType}) - OK`);
        if (blob.size >= 1024) {
          addDiagLog('Fetch-Success', `✅ Tải thành công từ candidate #${i + 1}: ${targetUrl.substring(0, 60)} (${blob.size} bytes)`);
          return blob;
        } else {
          addDiagLog('Fetch-Warn', `⚠️ Candidate #${i + 1} trả về file quá nhỏ (<1KB): ${blob.size}B`);
        }
      } else {
        attempts.push(`[#${i + 1}] HTTP ${response.status} (${contentType})`);
        addDiagLog('Fetch-Fail', `❌ Candidate #${i + 1} thất bại -> HTTP ${response.status}`);
        lastError = new Error(`HTTP ${response.status} khi tải từ ${targetUrl.substring(0, 60)}`);
      }
    } catch (err) {
      clearTimeout(timeoutId);
      const errMsg = err.name === 'AbortError' ? 'Timeout 12s' : err.message;
      attempts.push(`[#${i + 1}] Lỗi mạng: ${errMsg}`);
      addDiagLog('Fetch-Error', `❌ Candidate #${i + 1} lỗi mạng: ${errMsg}`);
      lastError = err;
    }
  }

  const finalMsg = `Không tải được ảnh sau ${candidates.length} lần thử. Chi tiết: ${attempts.join('; ')}`;
  addDiagLog('Fetch-Fatal', `⛔ ${finalMsg}`);
  throw new Error(finalMsg);
}

// Convert Blob to Data URL safely in Worker without DOM FileReader dependency
async function blobToDataUrlWorker(blob) {
  const buffer = await blob.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  const chunkSize = 0x8000;
  for (let i = 0; i < len; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunkSize, len)));
  }
  const base64 = btoa(binary);
  return `data:${blob.type || 'image/jpeg'};base64,${base64}`;
}

// Convert image blob to clean, metadata-stripped JPG using OffscreenCanvas (Manifest V3 native)
async function convertBlobToCleanJpgWorker(blob, quality = 0.92, maxDimension = null, cropBottomPercent = 0) {
  try {
    const imageBitmap = await createImageBitmap(blob);
    const sourceWidth = imageBitmap.width;
    const sourceHeight = imageBitmap.height;
    const safeCrop = Math.max(0, Math.min(25, Number(cropBottomPercent) || 0));
    const croppedSourceHeight = Math.max(1, Math.round(sourceHeight * (1 - safeCrop / 100)));
    const scale = maxDimension ? Math.min(1, maxDimension / Math.max(sourceWidth, croppedSourceHeight)) : 1;
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(croppedSourceHeight * scale));

    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(imageBitmap, 0, 0, sourceWidth, croppedSourceHeight, 0, 0, targetWidth, targetHeight);
    imageBitmap.close();

    const cleanBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return cleanBlob;
  } catch (err) {
    console.warn('[Background] OffscreenCanvas conversion fallback:', err);
    return blob;
  }
}

async function fetchImageAsBase64(imageUrl) {
  const blob = await fetchImageAsBlob(imageUrl);
  const dataUrl = await blobToDataUrlWorker(blob);
  const base64 = dataUrl.split(',')[1];
  return {
    base64: base64,
    size: blob.size,
    type: blob.type
  };
}

// ============ DOWNLOAD SINGLE IMAGE VIA chrome.downloads ============
async function downloadImageFile(imageUrl, filename, options = {}) {
  let blob = await fetchImageAsBlob(imageUrl);
  const cropPct = Number(options.cropBottomPercent) || 0;
  if (options.cleanJpg || cropPct > 0) {
    blob = await convertBlobToCleanJpgWorker(blob, 0.94, null, cropPct);
  }
  const dataUrl = await blobToDataUrlWorker(blob);

  return new Promise((resolve, reject) => {
    chrome.downloads.download({
      url: dataUrl,
      filename: filename,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(downloadId);
      }
    });
  });
}

// ============ DOWNLOAD SINGLE VIDEO VIA chrome.downloads (STREAMING HD MP4) ============
async function downloadVideoFile(videoUrl, filename) {
  let url = (videoUrl || '').trim();
  if (url.startsWith('//')) url = 'https:' + url;
  if (!url.startsWith('http')) url = 'https:' + url;
  url = url.replace(/^http:/, 'https:');

  const safeFilename = (filename || `instagram_video_${Date.now()}.mp4`)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_');

  return new Promise((resolve, reject) => {
    chrome.downloads.download({
      url: url,
      filename: safeFilename,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(downloadId);
      }
    });
  });
}

// ============ PERSISTENT BACKGROUND POST DOWNLOAD & SAVE ENGINE ============
// Runs in Background Service Worker: Switching tabs will NEVER stop or interrupt download!
async function backgroundProcessAndSavePost(payload) {
  const mediaData = payload.mediaData || {};
  const selectedUrls = payload.selectedUrls || mediaData.images || [];
  if (!selectedUrls.length) {
    throw new Error('Không có ảnh nào để tải.');
  }

  const postId = payload.postId || mediaData.itemId || String(Date.now());
  const cropBottomPercent = Number(payload.cropBottomPercent) || 0;
  const authorName = mediaData.author || (mediaData.platform === 'vk' ? 'Tác giả VK' : (mediaData.platform === 'rednote' || mediaData.platform === 'xhs' ? 'Tác giả RedNote' : (mediaData.platform === 'weibo' ? 'Tác giả Weibo' : (mediaData.platform === 'meta_ai' ? 'Meta AI' : (mediaData.platform === 'instagram' ? 'Tác giả Instagram' : 'Tác giả Douyin')))));
  const total = selectedUrls.length;

  let backgroundState = {
    active: true,
    postId,
    author: authorName,
    total,
    current: 0,
    statusText: `Bắt đầu tải ${total} ảnh từ @${authorName}...`,
    startedAt: Date.now()
  };

  await chrome.storage.local.set({ backgroundDownload: backgroundState });
  if (chrome.action?.setBadgeText) {
    chrome.action.setBadgeText({ text: '⏳' });
    chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
  }

  const cleanImages = [];

  for (let i = 0; i < selectedUrls.length; i++) {
    const url = selectedUrls[i];
    const statusText = `Đang tải ảnh ${i + 1}/${total} ở chế độ nền (chuyển tab vẫn tải)...`;
    backgroundState.current = i + 1;
    backgroundState.statusText = statusText;

    await chrome.storage.local.set({ backgroundDownload: backgroundState });
    if (chrome.action?.setBadgeText) {
      chrome.action.setBadgeText({ text: `${i + 1}/${total}` });
    }
    chrome.runtime.sendMessage({
      type: 'BACKGROUND_DOWNLOAD_PROGRESS',
      payload: { ...backgroundState }
    }).catch(() => {});

    try {
      const rawBlob = await fetchImageAsBlob(url);
      const cleanJpgBlob = await convertBlobToCleanJpgWorker(rawBlob, 0.92, null, cropBottomPercent);
      const cleanDataUrl = await blobToDataUrlWorker(cleanJpgBlob);
      const thumbnailBlob = await convertBlobToCleanJpgWorker(cleanJpgBlob, 0.68, 480);
      const thumbnailDataUrl = await blobToDataUrlWorker(thumbnailBlob);

      cleanImages.push({
        filename: `photo_${String(i + 1).padStart(2, '0')}.jpg`,
        dataUrl: cleanDataUrl,
        thumbnailDataUrl: thumbnailDataUrl,
        tags: []
      });
    } catch (imgErr) {
      console.warn(`[Background] Lỗi tải ảnh ${i + 1}:`, imgErr);
    }
  }

  let avatarDataUrl = '';
  if (mediaData.avatar) {
    try {
      const rawAvatar = await fetchImageAsBlob(mediaData.avatar);
      const cleanAvatar = await convertBlobToCleanJpgWorker(rawAvatar, 0.8, 512);
      avatarDataUrl = await blobToDataUrlWorker(cleanAvatar);
    } catch (avErr) {
      console.warn('[Background] Lỗi tải avatar:', avErr);
    }
  }

  const postRecord = {
    id: postId,
    platform: mediaData.platform || 'douyin',
    author: authorName,
    authorId: mediaData.authorId || '',
    avatar: avatarDataUrl || mediaData.avatar || '',
    createTime: mediaData.createTime || 'Không xác định',
    createTimestamp: mediaData.createTimestamp || 0,
    desc: payload.desc || mediaData.desc || '',
    notes: payload.notes || '',
    englishCaption: payload.englishCaption || mediaData.englishCaption || '',
    sourceUrl: mediaData.url || '',
    images: cleanImages,
    thumbUrl: cleanImages.length > 0 ? cleanImages[0].thumbnailDataUrl : '',
    status: 'pending',
    imageProcessed: false,
    savedAt: Date.now()
  };

  if (typeof DouyinDB !== 'undefined') {
    await DouyinDB.savePost(postRecord);
  }

  backgroundState = {
    active: false,
    complete: true,
    savedPostId: postRecord.id,
    author: authorName,
    total,
    current: cleanImages.length,
    statusText: `✅ Đã tải xong ${cleanImages.length}/${total} ảnh!`,
    finishedAt: Date.now()
  };

  await chrome.storage.local.set({ backgroundDownload: backgroundState });
  if (chrome.action?.setBadgeText) {
    chrome.action.setBadgeText({ text: '✓' });
    setTimeout(() => chrome.action.setBadgeText({ text: '' }), 5000);
  }

  chrome.runtime.sendMessage({
    type: 'BACKGROUND_DOWNLOAD_COMPLETE',
    payload: {
      postId: postRecord.id,
      author: authorName,
      count: cleanImages.length
    }
  }).catch(() => {});

  if (chrome.notifications?.create) {
    const platformLabel = mediaData.platform === 'weibo' ? 'Weibo' : (mediaData.platform === 'meta_ai' ? 'Meta AI' : (mediaData.platform === 'instagram' ? 'Instagram' : (mediaData.platform === 'rednote' || mediaData.platform === 'xhs' ? 'RedNote' : (mediaData.platform === 'vk' ? 'VK' : 'Douyin'))));
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: `Tải ảnh ${platformLabel} hoàn tất!`,
      message: `Đã tải xong ${cleanImages.length} ảnh của @${authorName}. Dữ liệu đã sẵn sàng trong Offline Studio!`
    });
  }

  if (payload.openViewer) {
    chrome.tabs.create({
      url: chrome.runtime.getURL(`viewer/viewer.html?id=${postRecord.id}`)
    });
  }

  return postRecord;
}

// ============ MESSAGE LISTENER ============
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  // The on-page Douyin button requests the panel during its user gesture.
  if (request.type === 'OPEN_SIDE_PANEL') {
    if (!chrome.sidePanel?.open || !sender.tab?.windowId) {
      sendResponse({ success: false, error: 'Trình duyệt chưa hỗ trợ Side Panel.' });
      return false;
    }

    chrome.sidePanel.open({ windowId: sender.tab.windowId })
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Fetch image as base64
  if (request.type === 'FETCH_IMAGE_BASE64') {
    addDiagLog('IPC', `Nhận yêu cầu FETCH_IMAGE_BASE64: ${request.url ? request.url.substring(0, 70) : 'n/a'}`);
    fetchImageAsBase64(request.url)
      .then(result => {
        addDiagLog('IPC', `✅ Trả kết quả FETCH_IMAGE_BASE64 thành công (${result.size} bytes)`);
        sendResponse({
          success: true,
          base64: result.base64,
          size: result.size,
          type: result.type
        });
      })
      .catch(err => {
        addDiagLog('IPC', `❌ Thất bại FETCH_IMAGE_BASE64: ${err.message}`);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  // Diagnostic Logs for debug modal
  if (request.type === 'GET_DIAGNOSTIC_LOGS') {
    sendResponse({
      success: true,
      logs: globalThis.__DIAGNOSTIC_LOGS__ || []
    });
    return true;
  }

  if (request.type === 'CLEAR_DIAGNOSTIC_LOGS') {
    globalThis.__DIAGNOSTIC_LOGS__ = [];
    sendResponse({ success: true });
    return true;
  }

  // Download single image to disk
  if (request.type === 'DOWNLOAD_IMAGE') {
    const isVk = request.url && (request.url.includes('userapi.com') || request.url.includes('vk.com') || request.url.includes('vk.ru'));
    const isXhs = request.url && (request.url.includes('xhscdn.com') || request.url.includes('xiaohongshu.com') || request.url.includes('rednote.com') || request.url.includes('xhslink.com'));
    const isWeibo = request.url && (request.url.includes('sinaimg.cn') || request.url.includes('weibo.com') || request.url.includes('weibo.cn') || request.url.includes('weibocdn.com'));
    const isInstagram = request.url && (request.url.includes('cdninstagram.com') || request.url.includes('fbcdn.net') || request.url.includes('instagram.com'));
    const defaultFilename = isVk ? 'vk_photo.jpg' : (isXhs ? 'rednote_photo.jpg' : (isWeibo ? 'weibo_photo.jpg' : (isInstagram ? 'instagram_photo.jpg' : 'douyin_photo.jpg')));
    downloadImageFile(request.url, request.filename || defaultFilename, {
      cleanJpg: Boolean(request.cleanJpg),
      cropBottomPercent: Number(request.cropBottomPercent) || 0
    })
      .then(id => sendResponse({ success: true, downloadId: id }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Download HD video directly (streaming MP4 via chrome.downloads, no base64 RAM bloat)
  if (request.type === 'DOWNLOAD_VIDEO') {
    downloadVideoFile(request.url, request.filename)
      .then(id => sendResponse({ success: true, downloadId: id }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Verify a single image URL can be fetched (size check)
  if (request.type === 'VERIFY_IMAGE_URL') {
    fetchImageAsBlob(request.url)
      .then(blob => sendResponse({
        success: true,
        size: blob.size,
        type: blob.type
      }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  // Start background post downloading & saving (runs in Service Worker even when tabs switch!)
  if (request.type === 'START_BACKGROUND_SAVE_POST') {
    backgroundProcessAndSavePost(request.payload || {})
      .then(postRecord => sendResponse({ success: true, postRecord }))
      .catch(async (err) => {
        console.error('[Background] Download error:', err);
        await chrome.storage.local.set({
          backgroundDownload: { active: false, complete: false, error: err.message }
        });
        if (chrome.action?.setBadgeText) {
          chrome.action.setBadgeText({ text: '!' });
          chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
          setTimeout(() => chrome.action.setBadgeText({ text: '' }), 5000);
        }
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  // Check background download status
  if (request.type === 'GET_BACKGROUND_DOWNLOAD_STATUS') {
    chrome.storage.local.get(['backgroundDownload'], (res) => {
      sendResponse({ success: true, status: res.backgroundDownload || null });
    });
    return true;
  }
});
