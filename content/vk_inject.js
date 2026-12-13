// Injected into MAIN world on vk.com / vk.ru to access window.cur & intercept VK photo/wall responses
(function () {
  'use strict';

  window.__VK_POST_CACHE__ = window.__VK_POST_CACHE__ || {};

  function resolveVkSizeEntry(entry, base) {
    if (!entry) return '';
    let path = '';
    if (typeof entry === 'string') path = entry;
    else if (Array.isArray(entry) && typeof entry[0] === 'string') path = entry[0];
    else if (typeof entry === 'object') path = entry.url || entry.src || '';
    if (!path) return '';
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    if (path.startsWith('//')) return 'https:' + path;
    if (base && typeof base === 'string') {
      const cleanBase = base.endsWith('/') ? base : (base + '/');
      const cleanPath = path.startsWith('/') ? path.slice(1) : path;
      return cleanBase + cleanPath + (cleanPath.includes('.') ? '' : '.jpg');
    }
    return '';
  }

  function getBestPhotoUrl(photoObj) {
    if (!photoObj || typeof photoObj !== 'object') return '';
    const base = photoObj.base || '';

    // 1. Original base photo
    if (photoObj.orig_photo && photoObj.orig_photo.url) {
      return photoObj.orig_photo.url;
    }

    // 2. Direct high-res string attributes (largest -> smallest)
    if (photoObj.w_src) return photoObj.w_src;
    if (photoObj.z_src) return photoObj.z_src;
    if (photoObj.y_src) return photoObj.y_src;
    if (photoObj.x_src) return photoObj.x_src;

    // 3. VK al_photos array format: w_ (2560), z_ (1280), y_ (807), x_ (604)
    for (const k of ['w_', 'z_', 'y_', 'x_']) {
      if (photoObj[k]) {
        const resolved = resolveVkSizeEntry(photoObj[k], base);
        if (resolved) return resolved;
      }
    }

    // 4. sizes array: prioritize base, w (2560), z (1280), y (807), x (604)
    if (Array.isArray(photoObj.sizes) && photoObj.sizes.length > 0) {
      const priority = ['base', 'w', 'z', 'y', 'x', 'm', 's'];
      for (const p of priority) {
        const found = photoObj.sizes.find(s => s && (s.type === p || s[0] === p));
        if (found) {
          const url = resolveVkSizeEntry(found.url || found.src || found[1], base);
          if (url) return url;
        }
      }

      let bestItem = null;
      let maxArea = 0;
      for (const s of photoObj.sizes) {
        if (!s) continue;
        const w = s.width || s.w || s[2] || 0;
        const h = s.height || s.h || s[3] || 0;
        const area = w * h;
        if (area > maxArea) {
          maxArea = area;
          bestItem = s;
        }
      }
      if (bestItem) {
        const u = resolveVkSizeEntry(bestItem.url || bestItem.src || bestItem[1], base);
        if (u) return u;
      }
    }

    if (photoObj.m_src) return photoObj.m_src;
    if (photoObj.src) return photoObj.src;
    return photoObj.url || '';
  }

  function addPhotoFromObj(photoObj, list) {
    if (!photoObj || typeof photoObj !== 'object') return;
    const u = getBestPhotoUrl(photoObj);
    if (u && !list.includes(u)) {
      list.push(u);
    }
  }

  // Deep search within a specific object for photo items
  function deepCollectPhotos(obj, results = [], depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return;
    if (obj.sizes || obj.orig_photo || obj.w_src || obj.z_src || obj.y_src) {
      addPhotoFromObj(obj, results);
      return;
    }
    const values = Array.isArray(obj) ? obj : Object.values(obj);
    for (const v of values) {
      if (v && typeof v === 'object') {
        deepCollectPhotos(v, results, depth + 1);
      }
    }
  }

  // Harvest photo lists from VK XHR/fetch responses (al_photos.php, al_wall.php, api.vk.ru)
  function harvestVkPayload(rawText, reqUrl) {
    if (!rawText || typeof rawText !== 'string') return;
    let text = rawText.trim();
    if (text.startsWith('<!--')) text = text.slice(4).trim();
    if (!text.includes('userapi.com') && !text.includes('vkuserphoto.ru')) return;

    try {
      const data = JSON.parse(text);
      const photos = [];
      const photoIds = [];
      let listKey = '';

      function walk(node, depth = 0) {
        if (!node || typeof node !== 'object' || depth > 10) return;
        if (node.listId && typeof node.listId === 'string' && !listKey) {
          listKey = node.listId;
        }
        if (node.sizes || node.orig_photo || node.w_src || node.z_src || node.y_src || node.w_ || node.z_ || node.y_ || node.x_) {
          const best = getBestPhotoUrl(node);
          if (best && !photos.includes(best)) photos.push(best);
          const pid = node.id ? String(node.id).replace(/^photo/, '') : '';
          if (pid) {
            const combo = node.owner_id !== undefined ? `${node.owner_id}_${pid}` : pid;
            if (!photoIds.includes(combo)) photoIds.push(combo);
          }
          return;
        }
        const vals = Array.isArray(node) ? node : Object.values(node);
        for (const v of vals) {
          if (v && typeof v === 'object') walk(v, depth + 1);
        }
      }
      walk(data);

      if (photos.length > 0) {
        const wallMatch = (reqUrl || '').match(/wall([-\d]+)_(\d+)/i) || text.match(/wall([-\d]+)_(\d+)/i);
        const entry = { images: photos, listId: listKey || (wallMatch ? `wall${wallMatch[1]}_${wallMatch[2]}` : '') };
        if (entry.listId) {
          window.__VK_POST_CACHE__[entry.listId] = entry;
          window.__VK_POST_CACHE__[entry.listId.replace(/^wall/, '')] = entry;
        }
        for (const pid of photoIds) {
          window.__VK_POST_CACHE__[`photo${pid}`] = entry;
          window.__VK_POST_CACHE__[pid] = entry;
        }
      }
    } catch (_) {}
  }

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this._vkUrl = typeof url === 'string' ? url : '';
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      this.addEventListener('load', function () {
        if (this._vkUrl && (this._vkUrl.includes('al_photos') || this._vkUrl.includes('al_wall') || this._vkUrl.includes('photos.get') || this._vkUrl.includes('wall.get'))) {
          harvestVkPayload(this.responseText, this._vkUrl);
        }
      });
      return origSend.apply(this, arguments);
    };
  } catch (_) {}

  try {
    const origFetch = window.fetch;
    window.fetch = function () {
      const arg = arguments[0];
      const urlStr = typeof arg === 'string' ? arg : (arg?.url || '');
      const p = origFetch.apply(this, arguments);
      if (urlStr && (urlStr.includes('al_photos') || urlStr.includes('al_wall') || urlStr.includes('photos.get') || urlStr.includes('wall.get'))) {
        p.then(res => {
          try {
            res.clone().text().then(t => harvestVkPayload(t, urlStr)).catch(() => {});
          } catch (_) {}
        }).catch(() => {});
      }
      return p;
    };
  } catch (_) {}

  function extractMainWorldVkData(reqPayload) {
    const result = {
      found: false,
      images: [],
      desc: '',
      photoId: '',
      author: '',
      date: '',
      listId: '',
      curPhotoUrl: ''
    };

    try {
      const cur = window.cur || {};
      const rawUrl = (reqPayload && reqPayload.url) || window.location.href || '';
      const decodedUrl = decodeURIComponent(rawUrl);
      const wallMatch = decodedUrl.match(/wall([-\d]+)_(\d+)/i);
      const photoMatch = decodedUrl.match(/z=photo([-\d]+)_(\d+)(?:\/([^&/]+))?/i) ||
                         decodedUrl.match(/\/photo([-\d]+)_(\d+)/i);
      const targetWallId = wallMatch ? `wall${wallMatch[1]}_${wallMatch[2]}` : null;
      const targetWallRaw = wallMatch ? `${wallMatch[1]}_${wallMatch[2]}` : null;
      const targetPostIdOnly = wallMatch ? wallMatch[2] : null;
      const targetPhotoRaw = photoMatch ? `${photoMatch[1]}_${photoMatch[2]}` : null;
      const targetPhotoFull = photoMatch ? `photo${photoMatch[1]}_${photoMatch[2]}` : null;
      const targetListFromUrl = (photoMatch && photoMatch[3]) ? photoMatch[3] : null;

      // 0. Check intercepted VK API cache first (exact match by wallId / listId / photoId)
      const cache = window.__VK_POST_CACHE__ || {};
      const cachedEntry =
        (targetWallId && cache[targetWallId]) ||
        (targetWallRaw && cache[targetWallRaw]) ||
        (targetListFromUrl && cache[targetListFromUrl]) ||
        (targetPhotoFull && cache[targetPhotoFull]) ||
        (targetPhotoRaw && cache[targetPhotoRaw]);
      if (cachedEntry && Array.isArray(cachedEntry.images) && cachedEntry.images.length > 0) {
        result.found = true;
        result.images = [...cachedEntry.images];
        result.listId = cachedEntry.listId || targetWallId || targetListFromUrl || '';
        return result;
      }

      // Helper: check if an object/array contains targetPhotoRaw
      function containsPhotoId(obj, photoRaw, depth = 0) {
        if (!obj || typeof obj !== 'object' || !photoRaw || depth > 6) return false;
        const oid = String(obj.id || obj.raw || '').replace(/^photo/, '');
        const combo = (obj.owner_id !== undefined && obj.id !== undefined) ? `${obj.owner_id}_${obj.id}` : '';
        if (oid === photoRaw || combo === photoRaw) return true;
        const vals = Array.isArray(obj) ? obj : Object.values(obj);
        for (const v of vals) {
          if (v && typeof v === 'object' && containsPhotoId(v, photoRaw, depth + 1)) return true;
        }
        return false;
      }

      // 1. Photoviewer modal or photo data in memory
      if (cur.pvCurPhoto || cur.pvData || cur.pvList || document.getElementById('pv_box')) {
        let targetListObj = null;

        if (cur.pvData && typeof cur.pvData === 'object') {
          // Priority A: Exact list key from URL (e.g. wall74543688_55815 or album12345_00)
          if (targetWallId && cur.pvData[targetWallId]) {
            targetListObj = cur.pvData[targetWallId];
            result.listId = targetWallId;
          } else if (targetListFromUrl && cur.pvData[targetListFromUrl]) {
            targetListObj = cur.pvData[targetListFromUrl];
            result.listId = targetListFromUrl;
          }
          // Priority B: Find the exact key in cur.pvData that actually contains targetPhotoRaw (prevents stale pvListId!)
          else if (targetPhotoRaw) {
            for (const key of Object.keys(cur.pvData)) {
              if (containsPhotoId(cur.pvData[key], targetPhotoRaw)) {
                targetListObj = cur.pvData[key];
                result.listId = key;
                break;
              }
            }
          }
          // Priority C: cur.pvListId (only if no targetPhotoRaw or it contains targetPhotoRaw)
          if (!targetListObj && cur.pvListId && cur.pvData[cur.pvListId]) {
            if (!targetPhotoRaw || containsPhotoId(cur.pvData[cur.pvListId], targetPhotoRaw)) {
              targetListObj = cur.pvData[cur.pvListId];
              result.listId = cur.pvListId;
            }
          }
          // Priority D: targetWallRaw / partial key match
          if (!targetListObj && targetWallRaw) {
            if (cur.pvData[targetWallRaw]) {
              targetListObj = cur.pvData[targetWallRaw];
              result.listId = targetWallRaw;
            } else {
              for (const key of Object.keys(cur.pvData)) {
                if (key.includes(targetWallRaw) || (targetWallId && key.includes(targetWallId))) {
                  targetListObj = cur.pvData[key];
                  result.listId = key;
                  break;
                }
              }
            }
          }
        }

        // If matched to a specific post/album list in cur.pvData:
        if (targetListObj) {
          deepCollectPhotos(targetListObj, result.images);
        }

        // Priority E: If no target container found by key, filter cur.pvData by target post attributes or cur.pvList
        if (result.images.length === 0 && cur.pvData && typeof cur.pvData === 'object') {
          // E1. Check if cur.pvList is an array of photo IDs for this modal
          if (Array.isArray(cur.pvList) && cur.pvList.length > 0) {
            const pvListSet = new Set(cur.pvList.map(item => {
              if (typeof item === 'string') return item.replace(/^photo/, '');
              if (item && item.id) return String(item.id).replace(/^photo/, '');
              return String(item);
            }));

            function collectMatchingPvList(obj, depth = 0) {
              if (!obj || typeof obj !== 'object' || depth > 6) return;
              if (obj.sizes || obj.orig_photo || obj.w_src || obj.z_src || obj.y_src || obj.src) {
                const objId = String(obj.id || obj.raw || '').replace(/^photo/, '');
                const rawCombo = `${obj.owner_id}_${obj.id}`;
                if (pvListSet.has(objId) || pvListSet.has(rawCombo) || pvListSet.has(String(obj.id))) {
                  addPhotoFromObj(obj, result.images);
                  return;
                }
              }
              const vals = Array.isArray(obj) ? obj : Object.values(obj);
              for (const v of vals) {
                if (v && typeof v === 'object') collectMatchingPvList(v, depth + 1);
              }
            }
            collectMatchingPvList(cur.pvData);
          }

          // E2. Filter cur.pvData by matching post_id / listId
          if (result.images.length === 0 && (targetWallId || targetPostIdOnly)) {
            function collectMatchingPost(obj, depth = 0) {
              if (!obj || typeof obj !== 'object' || depth > 6) return;
              if (obj.sizes || obj.orig_photo || obj.w_src || obj.z_src || obj.y_src) {
                const isMatch = (targetWallId && (obj.listId === targetWallId || obj.context === targetWallId)) ||
                                (targetPostIdOnly && (String(obj.post_id) === String(targetPostIdOnly)));
                if (isMatch) {
                  addPhotoFromObj(obj, result.images);
                  return;
                }
              }
              const vals = Array.isArray(obj) ? obj : Object.values(obj);
              for (const v of vals) {
                if (v && typeof v === 'object') collectMatchingPost(v, depth + 1);
              }
            }
            collectMatchingPost(cur.pvData);
          }

          // E3. If cur.pvData has only 1 key/group and no conflicting targetPhotoRaw, collect all
          if (result.images.length === 0 && !targetPhotoRaw) {
            const keys = Object.keys(cur.pvData);
            if (keys.length === 1) {
              deepCollectPhotos(cur.pvData[keys[0]], result.images);
              result.listId = keys[0];
            }
          }
        }

        // Active single photo in photoviewer (cur.pvCurPhoto) — verify it matches targetPhotoRaw if present
        if (cur.pvCurPhoto && typeof cur.pvCurPhoto === 'object') {
          const curPhotoId = String(cur.pvCurPhoto.id || '').replace(/^photo/, '');
          const curPhotoCombo = cur.pvCurPhoto.owner_id !== undefined ? `${cur.pvCurPhoto.owner_id}_${curPhotoId}` : curPhotoId;
          const isCurPhotoValid = !targetPhotoRaw || curPhotoId === targetPhotoRaw || curPhotoCombo === targetPhotoRaw;
          if (isCurPhotoValid) {
            const curBest = getBestPhotoUrl(cur.pvCurPhoto);
            result.curPhotoUrl = curBest || '';
            if (curBest && !result.images.includes(curBest)) {
              if (result.images.length === 0) {
                result.images.push(curBest);
              }
            }
            result.desc = cur.pvCurPhoto.desc || '';
            result.photoId = cur.pvCurPhoto.id ? String(cur.pvCurPhoto.id) : '';
            result.author = cur.pvCurPhoto.author ? String(cur.pvCurPhoto.author) : '';
            result.date = cur.pvCurPhoto.date ? String(cur.pvCurPhoto.date) : '';
            if (!result.listId && cur.pvCurPhoto.listId) {
              result.listId = String(cur.pvCurPhoto.listId);
            }
          }
        }
      }

      // 2. Feed / Wall post in memory (cur.wallData)
      if (result.images.length === 0 && cur.wallData && typeof cur.wallData === 'object') {
        if (targetWallRaw && cur.wallData[targetWallRaw]) {
          deepCollectPhotos(cur.wallData[targetWallRaw], result.images);
        } else if (targetWallId && cur.wallData[targetWallId]) {
          deepCollectPhotos(cur.wallData[targetWallId], result.images);
        }
      }

      if (result.images.length > 0) {
        result.found = true;
      }
    } catch (e) {
      console.warn('[Douyin→FB / VK Inject] Error inspecting window.cur:', e);
    }

    return result;
  }

  // Direct HD fetch via VK al_photos.php?act=show when cache doesn't have the post yet
  async function fetchVkPhotosFromApi(targetPhotoRaw, listId) {
    if (!targetPhotoRaw && !listId) return null;
    try {
      const params = new URLSearchParams();
      params.set('al', '1');
      if (listId) params.set('list', listId);
      if (targetPhotoRaw) params.set('photo', targetPhotoRaw);
      const res = await fetch('/al_photos.php?act=show', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: params.toString()
      });
      if (!res.ok) return null;
      const text = await res.text();
      harvestVkPayload(text, listId || targetPhotoRaw);
      const cache = window.__VK_POST_CACHE__ || {};
      return (listId && cache[listId]) ||
             (targetPhotoRaw && (cache[`photo${targetPhotoRaw}`] || cache[targetPhotoRaw])) ||
             null;
    } catch (_) {
      return null;
    }
  }

  // Listen for request from isolated content script
  window.addEventListener('message', async function (event) {
    if (!event.data || event.data.type !== 'REQ_EXTRACT_VK') return;

    let result = extractMainWorldVkData(event.data.payload);
    if (!result.found) {
      const rawUrl = (event.data.payload && event.data.payload.url) || window.location.href || '';
      const decodedUrl = decodeURIComponent(rawUrl);
      const photoMatch = decodedUrl.match(/z=photo([-\d]+)_(\d+)(?:\/([^&/]+))?/i) ||
                         decodedUrl.match(/\/photo([-\d]+)_(\d+)/i);
      const wallMatch = decodedUrl.match(/wall([-\d]+)_(\d+)/i);
      const targetPhotoRaw = photoMatch ? `${photoMatch[1]}_${photoMatch[2]}` : '';
      const listId = (wallMatch ? `wall${wallMatch[1]}_${wallMatch[2]}` : '') ||
                     (photoMatch && photoMatch[3] ? photoMatch[3] : '');

      if (targetPhotoRaw || listId) {
        const fetched = await fetchVkPhotosFromApi(targetPhotoRaw, listId);
        if (fetched && Array.isArray(fetched.images) && fetched.images.length > 0) {
          result.found = true;
          result.images = [...fetched.images];
          result.listId = fetched.listId || listId;
        }
      }
    }

    window.postMessage({
      type: 'RES_EXTRACT_VK',
      payload: result
    }, '*');
  });
})();
