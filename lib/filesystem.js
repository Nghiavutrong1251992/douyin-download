// Persistent user-selected folder support using the File System Access API.
const DouyinFiles = {
  SETTING_KEY: 'offlineDirectoryHandle',
  _handle: null,

  async chooseDirectory() {
    if (!window.showDirectoryPicker) {
      throw new Error('Trình duyệt chưa hỗ trợ chọn thư mục. Hãy dùng Chrome hoặc Edge mới nhất.');
    }
    const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'douyin-offline-library' });
    await DouyinDB.setSetting(this.SETTING_KEY, handle);
    this._handle = handle;
    return handle;
  },

  async getDirectoryHandle(requestPermission = false) {
    const handle = this._handle || await DouyinDB.getSetting(this.SETTING_KEY);
    if (!handle) return null;
    this._handle = handle;
    try {
      let permission = await handle.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted' && requestPermission) {
        permission = await handle.requestPermission({ mode: 'readwrite' });
      }
      return permission === 'granted' ? handle : null;
    } catch (err) {
      // Catch SecurityError if requestPermission called without user gesture
      return null;
    }
  },

  async getDirectoryInfo() {
    const handle = this._handle || await DouyinDB.getSetting(this.SETTING_KEY);
    if (!handle) return { configured: false, name: '', permission: 'prompt' };
    this._handle = handle;
    return { configured: true, name: handle.name, permission: await handle.queryPermission({ mode: 'readwrite' }) };
  },

  async getLibraryDir(root, create = false) {
    if (!root) return null;
    if (root.name && root.name.toLowerCase() === 'douyin_offline') {
      return root;
    }
    try {
      return await root.getDirectoryHandle('Douyin_Offline', { create });
    } catch (err) {
      if (create) throw err;
      return null;
    }
  },

  async runWithConcurrency(items, limit, worker) {
    if (!items || !items.length) return [];
    const results = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    });
    await Promise.all(workers);
    return results;
  },

  async buildFolderIndex(libraryDir) {
    const names = [];
    if (!libraryDir) return names;
    for await (const [name, handle] of libraryDir.entries()) {
      if (handle.kind === 'directory') names.push(name);
    }
    return names;
  },

  async savePost(post, options = {}) {
    const root = await this.getDirectoryHandle(Boolean(options.requestPermission));
    if (!root) throw new Error('Chưa chọn thư mục hoặc Chrome cần bạn cấp lại quyền ghi.');
    const libraryDir = await this.getLibraryDir(root, true);
    const folderName = await this.findPostFolderName(libraryDir, post, options.folderIndex) || this.getPostFolderName(post);
    if (Array.isArray(options.folderIndex) && !options.folderIndex.includes(folderName)) {
      options.folderIndex.push(folderName);
    }
    const postDir = await libraryDir.getDirectoryHandle(folderName, { create: true });
    const imagesDir = await postDir.getDirectoryHandle('images', { create: true });
    const expectedFiles = new Set((post.images || []).map((image, index) =>
      this.safeName(image.filename || `photo_${String(index + 1).padStart(2, '0')}.jpg`, 80)
    ));

    // Collect existing images on disk & remove deleted ones
    const existingImages = new Map();
    const toDelete = [];
    for await (const [name, handle] of imagesDir.entries()) {
      if (handle.kind === 'file' && /\.(jpe?g|png|webp|heic)$/i.test(name)) {
        if (!expectedFiles.has(name)) {
          toDelete.push(name);
        } else {
          existingImages.set(name, handle);
        }
      }
    }
    for (const name of toDelete) {
      try {
        await imagesDir.removeEntry(name);
      } catch (err) {
        console.warn(`Không thể xóa file ${name} trên đĩa:`, err?.name ? `${err.name}: ${err.message}` : (err?.message || err));
      }
    }

    // Only write images that are missing on disk (unless forceOverwriteImages is true)
    const forceOverwrite = Boolean(options.forceOverwriteImages);
    const imagesToWrite = [];
    for (let index = 0; index < (post.images || []).length; index++) {
      const image = post.images[index];
      const fileName = this.safeName(image.filename || `photo_${String(index + 1).padStart(2, '0')}.jpg`, 80);
      if (!image.dataUrl || (!image.dataUrl.startsWith('data:') && !image.dataUrl.startsWith('blob:'))) continue;
      if (!forceOverwrite && existingImages.has(fileName)) {
        try {
          const existingFile = await existingImages.get(fileName).getFile();
          if (existingFile.size > 0) continue; // Already synced on disk!
        } catch (_) {}
      }
      imagesToWrite.push({ fileName, dataUrl: image.dataUrl });
    }

    if (imagesToWrite.length > 0) {
      await this.runWithConcurrency(imagesToWrite, 6, ({ fileName, dataUrl }) =>
        this.writeDataUrl(imagesDir, fileName, dataUrl)
      );
    }

    const normalizedProvinces = typeof LocationTagger !== 'undefined'
      ? LocationTagger.parseProvinces(post.provinces && post.provinces.length ? post.provinces : post.province)
      : (Array.isArray(post.provinces) ? post.provinces : (post.province ? String(post.province).split(/[,;|/]+/).map(s => s.trim()).filter(Boolean) : []));

    const metaJson = JSON.stringify({
      id: post.id,
      author: post.author || '',
      publishedAt: post.createTime || '',
      publishedTimestamp: post.createTimestamp || 0,
      publishDateManual: Boolean(post.publishDateManual),
      sourceUrl: post.sourceUrl || post.url || '',
      province: normalizedProvinces.join(', '),
      provinces: normalizedProvinces,
      notes: post.notes || '',
      status: post.status || 'pending',
      imageProcessed: Boolean(post.imageProcessed),
      folderName: post.folderName || folderName,
      images: (post.images || []).map((image, index) => ({
        filename: image.filename || `photo_${String(index + 1).padStart(2, '0')}.jpg`,
        tags: image.tags || []
      }))
    }, null, 2);

    await Promise.all([
      this.writeTextIfChanged(postDir, 'caption_facebook.txt', post.englishCaption || ''),
      this.writeTextIfChanged(postDir, 'caption_original.txt', post.desc || ''),
      this.writeTextIfChanged(postDir, 'notes.txt', post.notes || ''),
      this.writeTextIfChanged(postDir, 'metadata.json', metaJson)
    ]);

    const prefix = root.name.toLowerCase() === 'douyin_offline' ? root.name : `${root.name}/Douyin_Offline`;
    return `${prefix}/${folderName}`;
  },

  async syncAll(posts, options = {}) {
    const paths = [];
    for (const post of posts) paths.push(await this.savePost(post, options));
    return paths;
  },

  async collectPostDirectories(root, libraryDir) {
    const postDirs = [];
    const seenNames = new Set();

    const scanDir = async (dirHandle, isLibrary = true) => {
      if (!dirHandle) return;
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind !== 'directory') continue;
        if (name.toLowerCase() === 'douyin_offline') {
          // Nested Douyin_Offline folder -> traverse inside recursively
          await scanDir(handle, true);
          continue;
        }
        if (seenNames.has(name)) continue;

        let isPost = false;
        try {
          await handle.getFileHandle('metadata.json');
          isPost = true;
        } catch (_) {
          try {
            await handle.getDirectoryHandle('images');
            isPost = true;
          } catch (_) {
            for await (const [fileName, fileHandle] of handle.entries()) {
              if (fileHandle.kind === 'file' && /\.(jpe?g|png|webp|heic)$/i.test(fileName)) {
                isPost = true;
                break;
              }
            }
          }
        }

        if (isPost) {
          seenNames.add(name);
          postDirs.push({ folderName: name, handle });
        }
      }
    };

    if (libraryDir) {
      await scanDir(libraryDir, true);
    }
    if (root && root !== libraryDir) {
      await scanDir(root, false);
    }

    return postDirs;
  },

  async readPostFromDirectory(handle, folderName) {
    let metadata = null;
    try {
      const metaText = await this.readText(handle, 'metadata.json');
      metadata = JSON.parse(metaText.replace(/^\uFEFF/, ''));
    } catch (_) {
      metadata = null;
    }

    let imagesDir = null;
    try {
      imagesDir = await handle.getDirectoryHandle('images');
    } catch (_) {
      imagesDir = handle;
    }

    const images = [];
    const processedFiles = new Set();

    if (metadata && Array.isArray(metadata.images)) {
      const metaImgs = metadata.images.filter(info => info && info.filename);
      const loadedMeta = await this.runWithConcurrency(metaImgs, 6, async (imageInfo) => {
        try {
          const dataUrl = await this.readDataUrl(imagesDir, imageInfo.filename);
          return {
            filename: imageInfo.filename,
            dataUrl,
            tags: Array.isArray(imageInfo.tags) ? imageInfo.tags : []
          };
        } catch (error) {
          if (error.name !== 'NotFoundError') {
            console.warn('Bỏ qua ảnh không đọc được trong metadata:', imageInfo.filename, error?.message || error);
          }
          return null;
        }
      });
      for (const item of loadedMeta) {
        if (item) {
          images.push(item);
          processedFiles.add(item.filename.toLowerCase());
        }
      }
    }

    try {
      const diskImages = [];
      for await (const [fileName, fileHandle] of imagesDir.entries()) {
        if (fileHandle.kind === 'file' && /\.(jpe?g|png|webp|heic)$/i.test(fileName)) {
          if (!processedFiles.has(fileName.toLowerCase())) {
            diskImages.push(fileName);
          }
        }
      }
      diskImages.sort();
      const loadedDisk = await this.runWithConcurrency(diskImages, 6, async (fileName) => {
        try {
          const dataUrl = await this.readDataUrl(imagesDir, fileName);
          return { filename: fileName, dataUrl, tags: [] };
        } catch (err) {
          console.warn('Bỏ qua file ảnh lỗi:', fileName, err);
          return null;
        }
      });
      for (const item of loadedDisk) {
        if (item) {
          images.push(item);
          processedFiles.add(item.filename.toLowerCase());
        }
      }
    } catch (err) {
      console.warn('Lỗi đọc danh sách file ảnh:', folderName, err);
    }

    if (images.length === 0) {
      return null;
    }

    let fallbackDate = '';
    let fallbackTimestamp = 0;
    let fallbackAuthor = 'Tác giả';
    let fallbackId = folderName;

    const folderMatch = folderName.match(/^(\d{4}-\d{2}-\d{2})_(@?[^_]+)_(.+)$/);
    if (folderMatch) {
      fallbackDate = folderMatch[1];
      fallbackTimestamp = Date.parse(folderMatch[1]) || 0;
      fallbackAuthor = folderMatch[2];
      fallbackId = folderMatch[3];
    } else {
      fallbackAuthor = folderName.replace(/[-_]/g, ' ');
    }

    const coverThumb = images[0] ? await this.createThumbnail(images[0].dataUrl, 360, 0.65) : '';
    if (images[0] && coverThumb) {
      images[0].thumbnailDataUrl = coverThumb;
    }

    const descText = (await this.readText(handle, 'caption_original.txt', true)) || (metadata?.desc || folderName);
    const notesText = (await this.readText(handle, 'notes.txt', true)) || metadata?.notes || '';
    const englishText = (await this.readText(handle, 'caption_facebook.txt', true)) || '';

    let provincesList = [];
    if (typeof LocationTagger !== 'undefined') {
      provincesList = LocationTagger.parseProvinces(
        (Array.isArray(metadata?.provinces) && metadata.provinces.length > 0) ? metadata.provinces : metadata?.province
      );
      if (provincesList.length === 0) {
        provincesList = LocationTagger.detectProvincesFromText([descText, englishText, notesText, folderName].filter(Boolean).join('\n'));
      }
    } else {
      const rawProv = Array.isArray(metadata?.provinces) ? metadata.provinces : (metadata?.province ? String(metadata.province).split(/[,;|/]+/) : []);
      provincesList = rawProv.map(s => String(s || '').trim()).filter(Boolean);
    }

    return {
      id: String(metadata?.id || fallbackId || folderName),
      author: metadata?.author || fallbackAuthor,
      authorId: metadata?.authorId || '',
      avatar: '',
      createTime: metadata?.publishedAt || fallbackDate || 'Không xác định',
      createTimestamp: metadata?.publishedTimestamp || fallbackTimestamp || 0,
      publishDateManual: Boolean(metadata?.publishDateManual),
      desc: descText,
      notes: notesText,
      englishCaption: englishText,
      sourceUrl: metadata?.sourceUrl || '',
      province: provincesList.join(', '),
      provinces: provincesList,
      folderName: metadata?.folderName || folderName,
      images,
      thumbUrl: coverThumb || '',
      status: metadata?.status || 'pending',
      imageProcessed: Boolean(metadata?.imageProcessed),
      savedAt: Date.parse(metadata?.exportedAt || '') || Date.now()
    };
  },

  async createThumbnail(dataUrl, maxDimension = 360, quality = 0.65) {
    if (!dataUrl || typeof Image === 'undefined') return '';
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          const sw = img.naturalWidth || img.width;
          const sh = img.naturalHeight || img.height;
          const scale = Math.min(1, maxDimension / Math.max(sw, sh));
          canvas.width = Math.max(1, Math.round(sw * scale));
          canvas.height = Math.max(1, Math.round(sh * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const thumb = canvas.toDataURL('image/jpeg', quality);
          canvas.width = 0;
          canvas.height = 0;
          img.src = '';
          resolve(thumb);
        } catch (_) {
          resolve('');
        }
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  },

  async importAllStreaming(options = {}) {
    const root = await this.getDirectoryHandle(Boolean(options.requestPermission));
    if (!root) throw new Error('Hãy chọn lại thư mục chứa ảnh hoặc Douyin_Offline.');

    const libraryDir = await this.getLibraryDir(root, false);
    const postDirs = await this.collectPostDirectories(root, libraryDir);
    const total = postDirs.length;
    let successCount = 0;
    let updatedMetaCount = 0;
    let skippedCount = 0;
    let imageCount = 0;

    // Build fast lookup map of posts already in IndexedDB for incremental sync
    const existingById = new Map();
    const existingByFolder = new Map();
    if (options.incremental !== false && typeof DouyinDB !== 'undefined') {
      try {
        const summaries = await DouyinDB.getPostsSummary();
        for (const s of summaries) {
          if (s.id) existingById.set(String(s.id), s);
          if (s.folderName) existingByFolder.set(s.folderName, s);
        }
      } catch (_) {}
    }

    for (let i = 0; i < postDirs.length; i++) {
      const { folderName, handle } = postDirs[i];
      if (options.onProgress) {
        options.onProgress({
          stage: 'reading',
          current: i + 1,
          total,
          folderName,
          successCount,
          updatedMetaCount,
          skippedCount,
          imageCount
        });
      }

      try {
        // Fast incremental check: read only tiny metadata.json + caption_original.txt first
        if (existingById.size > 0 || existingByFolder.size > 0) {
          let meta = null;
          try {
            const metaText = await this.readText(handle, 'metadata.json', true);
            if (metaText) meta = JSON.parse(metaText.replace(/^\uFEFF/, ''));
          } catch (_) {}

          const existing = (meta?.id && existingById.get(String(meta.id))) || existingByFolder.get(folderName);
          const expectedImgCount = Array.isArray(meta?.images) ? meta.images.length : 0;

          if (existing && expectedImgCount > 0 && existing.imageCount === expectedImgCount) {
            const diskDesc = (await this.readText(handle, 'caption_original.txt', true)) || meta?.desc || '';
            const diskEng = (await this.readText(handle, 'caption_facebook.txt', true)) || '';
            const diskNotes = (await this.readText(handle, 'notes.txt', true)) || meta?.notes || '';
            let diskProvinces = [];
            if (typeof LocationTagger !== 'undefined') {
              diskProvinces = LocationTagger.parseProvinces(
                (Array.isArray(meta?.provinces) && meta.provinces.length > 0) ? meta.provinces : meta?.province
              );
              if (diskProvinces.length === 0) {
                diskProvinces = LocationTagger.detectProvincesFromText([diskDesc, diskEng, diskNotes, folderName].filter(Boolean).join('\n'));
              }
            } else {
              const rawProv = Array.isArray(meta?.provinces) ? meta.provinces : (meta?.province ? String(meta.province).split(/[,;|/]+/) : []);
              diskProvinces = rawProv.map(s => String(s || '').trim()).filter(Boolean);
            }
            const diskProvinceStr = diskProvinces.join(', ');
            const diskTagsChanged = Array.isArray(meta?.images) && Array.isArray(existing.images) &&
              meta.images.some((mImg, idx) => {
                const mTags = Array.isArray(mImg?.tags) ? mImg.tags.join('|') : '';
                const eTags = Array.isArray(existing.images[idx]?.tags) ? existing.images[idx].tags.join('|') : '';
                return mTags !== eTags;
              });
            const needsMetaUpdate =
              (diskDesc && diskDesc !== (existing.desc || '')) ||
              (diskEng && diskEng !== (existing.englishCaption || '')) ||
              (diskNotes && diskNotes !== (existing.notes || '')) ||
              (diskProvinceStr && diskProvinceStr !== (existing.province || '')) ||
              diskTagsChanged ||
              (meta?.status && meta.status !== existing.status) ||
              (meta?.imageProcessed !== undefined && Boolean(meta.imageProcessed) !== Boolean(existing.imageProcessed));

            if (needsMetaUpdate && typeof DouyinDB !== 'undefined' && DouyinDB.updatePostMetadata) {
              await DouyinDB.updatePostMetadata(existing.id, {
                desc: diskDesc || existing.desc,
                englishCaption: diskEng || existing.englishCaption,
                notes: diskNotes || existing.notes,
                province: diskProvinceStr || existing.province,
                provinces: diskProvinces.length > 0 ? diskProvinces : existing.provinces,
                imageTags: diskTagsChanged ? meta.images.map(m => (Array.isArray(m?.tags) ? m.tags : [])) : undefined,
                status: meta?.status || existing.status,
                imageProcessed: meta?.imageProcessed !== undefined ? Boolean(meta.imageProcessed) : existing.imageProcessed,
                folderName: meta?.folderName || folderName
              });
              updatedMetaCount++;
            } else {
              skippedCount++;
            }
            continue;
          }
        }

        let post = await this.readPostFromDirectory(handle, folderName);
        if (post && post.images && post.images.length > 0) {
          if (options.onPost) {
            await options.onPost(post, i + 1, total);
          }
          successCount++;
          imageCount += post.images.length;
        }
        post = null;
      } catch (err) {
        console.warn(`Bỏ qua thư mục ${folderName}:`, err);
      }

      // Yield briefly only after reading heavy image posts
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    return { total, successCount, updatedMetaCount, skippedCount, imageCount };
  },

  async importAll(options = {}) {
    const posts = [];
    await this.importAllStreaming({
      ...options,
      onPost: async (post) => {
        posts.push(post);
      }
    });
    return posts;
  },

  async deletePostFolder(post, options = {}) {
    const root = await this.getDirectoryHandle(Boolean(options.requestPermission));
    if (!root) return false;
    try {
      const libraryDir = await this.getLibraryDir(root, false) || root;
      const folderName = await this.findPostFolderName(libraryDir, post);
      if (!folderName) return false;
      await libraryDir.removeEntry(folderName, { recursive: true });
      return true;
    } catch (error) {
      if (error.name === 'NotFoundError') return false;
      throw error;
    }
  },

  async writeDataUrl(directory, name, dataUrl) {
    if (!dataUrl) return;
    try {
      const response = await fetch(dataUrl);
      const file = await directory.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(await response.blob());
      await writable.close();
    } catch (err) {
      console.warn(`Lỗi ghi file ảnh ${name}:`, err?.message || err);
    }
  },

  async writeText(directory, name, text) {
    try {
      const file = await directory.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(text);
      await writable.close();
    } catch (err) {
      console.warn(`Lỗi ghi file ${name}:`, err?.name ? `${err.name}: ${err.message}` : (err?.message || err));
    }
  },

  async writeTextIfChanged(directory, name, text) {
    try {
      const current = await this.readText(directory, name, true);
      if (current === text) return false;
    } catch (_) {}
    await this.writeText(directory, name, text);
    return true;
  },

  async readText(directory, name, optional = false) {
    try {
      const handle = await directory.getFileHandle(name);
      return await (await handle.getFile()).text();
    } catch (error) {
      if (optional) return '';
      throw error;
    }
  },

  async readDataUrl(directory, name) {
    const handle = await directory.getFileHandle(name);
    const file = await handle.getFile();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  },

  safeName(value, maxLength) {
    return String(value || 'untitled').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
      .replace(/[. ]+$/g, '').replace(/\s+/g, '_').slice(0, maxLength) || 'untitled';
  },

  getPostFolderName(post) {
    if (post && post.folderName) return this.safeName(post.folderName, 90);
    const date = this.formatDate(post?.createTimestamp || post?.savedAt);
    return this.safeName(`${date}_${post?.author || 'douyin'}_${post?.id || ''}`, 90);
  },

  async findPostFolderName(libraryDir, post, folderIndex = null) {
    if (!post || !libraryDir) return null;
    const expected = this.getPostFolderName(post);
    const cleanId = String(post.id || '').replace(/^wb_/, '');
    const idSuffix = post?.id ? `_${this.safeName(post.id, 90)}` : null;
    const customExpected = post?.folderName ? this.safeName(post.folderName, 90) : null;

    const matchName = (name) => {
      if (name === expected || (customExpected && name === customExpected)) return true;
      if (idSuffix && name.endsWith(idSuffix)) return true;
      if (post.id && (name.includes(post.id) || (cleanId && name.includes(cleanId)))) return true;
      return false;
    };

    if (Array.isArray(folderIndex)) {
      return folderIndex.find(matchName) || null;
    }

    for await (const [name, handle] of libraryDir.entries()) {
      if (handle.kind === 'directory' && matchName(name)) {
        return name;
      }
    }
    return null;
  },

  async renamePostFolder(post, newFolderName, options = {}) {
    const root = await this.getDirectoryHandle(Boolean(options.requestPermission));
    if (!root) return false;
    try {
      const libraryDir = await this.getLibraryDir(root, true);
      const oldFolderName = await this.findPostFolderName(libraryDir, post);
      const safeNewName = this.safeName(newFolderName, 90);
      if (!safeNewName) throw new Error('Tên thư mục không hợp lệ');

      if (oldFolderName && oldFolderName !== safeNewName) {
        // Save post under new folder name
        const updatedPost = { ...post, folderName: safeNewName };
        await this.savePost(updatedPost, options);
        // Remove old folder entry
        try {
          await libraryDir.removeEntry(oldFolderName, { recursive: true });
        } catch (rmErr) {
          console.warn('Không thể xóa thư mục cũ sau khi đổi tên:', oldFolderName, rmErr);
        }
        return true;
      }
      return false;
    } catch (error) {
      console.warn('Lỗi đổi tên thư mục trên đĩa:', error);
      return false;
    }
  },

  formatDate(timestamp) {
    const numeric = Number(timestamp);
    const millis = numeric > 0 ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.now();
    const date = new Date(millis);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
};

if (typeof window !== 'undefined') window.DouyinFiles = DouyinFiles;
