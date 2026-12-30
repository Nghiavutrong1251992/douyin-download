// Shared multi-location / province detector & parser for both Browser (Studio) and Node.js scripts
(function (root) {
  'use strict';

  const POPULAR_PROVINCES = [
    'Đà Nẵng', 'Hội An', 'Huế', 'Phú Quốc', 'Hà Nội', 'Hạ Long',
    'Ninh Bình', 'Đà Lạt', 'Nha Trang', 'Sapa', 'TP. Hồ Chí Minh',
    'Tam Đảo', 'Cát Bà', 'Hà Giang', 'Quy Nhơn', 'Phan Thiết',
    'Vũng Tàu', 'Côn Đảo', 'Bắc Ninh', 'Hà Nam', 'Phú Thọ',
    'Quảng Bình', 'Phú Yên', 'Cao Bằng', 'Mộc Châu', 'Miền Tây',
    'Tây Bắc', 'Đồng Nai', 'Lý Sơn'
  ];

  // Each rule can contain plain substrings (matched case-insensitively) or RegExp patterns.
  // All matching locations are returned (supports multi-destination posts like Đà Nẵng + Huế + Hội An).
  const LOCATION_RULES = [
    {
      name: 'Phú Quốc',
      patterns: [
        'phú quốc', 'phu quoc', 'phuquoc', '富国', '富國',
        'hòn thơm', 'hon thom', 'an thới', 'an thoi',
        'bãi sao', 'bai sao', 'bãi trường', 'bai truong', 'hàm ninh',
        'sunset town', 'grand world', '富国大世界', 'cáp treo hòn thơm', 'cầu hôn'
      ]
    },
    {
      name: 'Đà Nẵng',
      patterns: [
        'đà nẵng', 'da nang', 'danang', '岘港', '峴港',
        'bà nà', 'ba na hill', 'bana hill', 'banasan', '巴拿山',
        'cầu vàng', 'golden bridge', '黃金佛手橋', '黄金佛手桥', '佛手桥',
        'sơn trà', 'son tra', 'linh ứng', 'linh ung', 'ngũ hành sơn', 'ngu hanh son',
        'mỹ khê', 'my khe', 'cầu rồng', 'dragon bridge', 'bán đảo sơn trà'
      ]
    },
    {
      name: 'Hội An',
      patterns: [
        'hội an', 'hoi an', 'hoian', '会安', '會安',
        'quảng nam', 'quang nam', 'chùa cầu', 'cù lao chàm', 'cu lao cham',
        'rừng dừa bảy mẫu', 'bảy mẫu', 'faifo'
      ]
    },
    {
      name: 'Huế',
      patterns: [
        'huế', '顺化', '順化', 'thừa thiên', 'thua thien',
        'đại nội', 'hoàng thành huế', 'hoang thanh hue', 'imperial city',
        'sông hương', 'huong river', '香江',
        'lăng khải định', 'lăng tự đức', 'lăng minh mạng', 'chùa thiên mụ',
        'lăng cô', 'lang co', 'cố đô huế', 'ancient city of hue',
        /(?:^|[^\p{L}\p{N}])hue(?:$|[^\p{L}\p{N}])/iu
      ]
    },
    {
      name: 'Hà Nội',
      patterns: [
        'hà nội', 'ha noi', 'hanoi', '河内', '河內', 'hànai',
        'hồ gươm', 'ho guom', 'hồ hoàn kiếm', 'hoan kiem', '还剑湖', '還劍湖',
        'ba đình', 'ba dinh', '巴亭广场', '巴亭廣場',
        'tây hồ', 'west lake', 'phố cổ hà nội', '36 phố phường', '三十六行街',
        'hỏa lò', 'hoả lò', 'hoa lo', '火炉监狱',
        'cầu long biên', 'long bien bridge', '龙边桥', '龍邊橋',
        'bát tràng', 'bat trang', 'phố đường tàu', 'train street', '火车街',
        'múa rối nước thăng long', 'thang long water puppet', '升龙水上木偶',
        'nhà thờ lớn hà nội', 'st. joseph', '河内大教堂', 'văn miếu', 'lăng bác'
      ]
    },
    {
      name: 'Hạ Long',
      patterns: [
        'hạ long', 'ha long', 'halong', '下龙', '下龍', '海上桂林',
        'quảng ninh', 'quang ninh', 'vân đồn', 'van don', 'cô tô', 'co to', 'tuần châu', 'bãi cháy'
      ]
    },
    {
      name: 'Ninh Bình',
      patterns: [
        'ninh bình', 'ninh binh', 'ninhbinh', '宁平', '寧平',
        'tràng an', 'trang an', '宁平长安',
        'tam cốc', 'tam coc', '三谷洞', 'bích động', 'bich dong',
        'hang múa', 'hang mua', '舞蹈洞穴',
        'bái đính', 'bai dinh', '拜顶寺', 'hoa lư', 'hoa lu', 'thung nham', '吞纳姆', '丁先皇庙'
      ]
    },
    {
      name: 'Đà Lạt',
      patterns: [
        'đà lạt', 'da lat', 'dalat', '大叻',
        'lâm đồng', 'lam dong', 'tuyền lâm', 'tuyen lam', 'langbiang', 'xuân hương', 'đồi chè cầu đất'
      ]
    },
    {
      name: 'Nha Trang',
      patterns: [
        'nha trang', 'nhatrang', '芽庄', '芽莊',
        'khánh hòa', 'khanh hoa', 'hòn tằm', 'hon tam', 'hòn tre', 'vinwonders nha trang',
        'bình hưng', 'bình ba', 'cam ranh', 'tháp bà ponagar', 'tháp trầm hương', '沉香塔', '芽庄珍珠岛'
      ]
    },
    {
      name: 'Sapa',
      patterns: [
        'sa pa', '沙坝', '沙壩', '萨帕',
        'fansipan', 'fansipang', 'phan xi păng', 'lào cai', 'lao cai',
        'ô quy hồ', 'o quy ho', 'bản cát cát', 'cat cat village',
        /(?:^|[^\p{L}\p{N}])sapa(?:$|[^\p{L}\p{N}])/iu
      ]
    },
    {
      name: 'TP. Hồ Chí Minh',
      patterns: [
        'hồ chí minh', 'ho chi minh', 'hochiminh', '胡志明',
        'sài gòn', 'sai gon', 'saigon', '西贡', '西貢',
        'bến thành', 'ben thanh', 'nhà thờ đức bà', 'bưu điện trung tâm',
        'dinh độc lập', 'phố đi bộ nguyễn huệ', 'thủ đức', 'bến bạch đằng', 'tàu bến sài gòn',
        /(?:^|[^\p{L}\p{N}])(?:hcm|tphcm|hcmc)(?:$|[^\p{L}\p{N}])/iu
      ]
    },
    {
      name: 'Tam Đảo',
      patterns: [
        'tam đảo', 'tam dao', 'tamdao', '三岛', '三島', 'vĩnh phúc', 'vinh phuc', '永福省'
      ]
    },
    {
      name: 'Cát Bà',
      patterns: [
        'cát bà', 'cat ba', 'catba', '吉婆', 'vịnh lan hạ', 'lan ha bay', 'hải phòng', 'hai phong', '海防'
      ]
    },
    {
      name: 'Hà Giang',
      patterns: [
        'hà giang', 'ha giang', 'hagiang', '河江',
        'mã pí lèng', 'ma pi leng', 'đồng văn', 'dong van',
        'lũng cú', 'lung cu', 'nho quế', 'nho que', 'hoàng su phì', 'mèo vạc', 'lô lô chải'
      ]
    },
    {
      name: 'Phan Thiết',
      patterns: [
        'phan thiết', 'phan thiet', 'phanthiet', '潘切',
        'mũi né', 'mui ne', 'muine', '美奈',
        'bình thuận', 'binh thuan', 'đồi cát bay', 'bàu trắng', 'bau trang', 'đảo phú quý', 'phu quy'
      ]
    },
    {
      name: 'Quy Nhơn',
      patterns: [
        'quy nhơn', 'quy nhon', 'quynhon', '归仁', '歸仁',
        'bình định', 'binh dinh', 'kỳ co', 'ky co', 'eo gió', 'eo gio', 'cù lao xanh', 'ghềnh ráng'
      ]
    },
    {
      name: 'Vũng Tàu',
      patterns: [
        'vũng tàu', 'vung tau', 'vungtau', '头顿', '頭頓',
        'bà rịa', 'ba ria', 'hồ tràm', 'ho tram', 'long hải', 'long hai'
      ]
    },
    {
      name: 'Côn Đảo',
      patterns: [
        'côn đảo', 'con dao', 'condao', '昆仑岛', '崑崙島'
      ]
    },
    {
      name: 'Bắc Ninh',
      patterns: [
        'bắc ninh', 'bac ninh', 'bacninh', '北宁', '北寧', 'núi non vua', 'nui non vua'
      ]
    },
    {
      name: 'Hà Nam',
      patterns: [
        'hà nam', 'ha nam', 'hanam', '哈南', 'tam chúc', 'tam chuc', 'chùa tam chúc', 'bảo quân'
      ]
    },
    {
      name: 'Phú Thọ',
      patterns: [
        'phú thọ', 'phu tho', 'phutho', 'đền hùng', 'den hung', 'giỗ tổ hùng vương', '雄王节', '雄王節'
      ]
    },
    {
      name: 'Quảng Bình',
      patterns: [
        'quảng bình', 'quang binh', 'phong nha', 'kẻ bàng', 'sơn đoòng', 'son doong', 'động thiên đường', 'đồng hới', '广平', '峰牙'
      ]
    },
    {
      name: 'Phú Yên',
      patterns: [
        'phú yên', 'phu yen', 'phuyen', 'tuy hòa', 'tuy hoa', 'gành đá đĩa', 'ghềnh đá đĩa', 'mũi điện', 'tháp nghinh phong', '富安'
      ]
    },
    {
      name: 'Cao Bằng',
      patterns: [
        'cao bằng', 'cao bang', 'caobang', '高平', 'bản giốc', 'ban gioc', '板约瀑布', 'pác bó', 'pac bo', 'mắt thần núi'
      ]
    },
    {
      name: 'Mộc Châu',
      patterns: [
        'mộc châu', 'moc chau', 'mocchau', '木州', 'sơn la', 'son la', 'tà xùa', 'ta xua'
      ]
    },
    {
      name: 'Tây Bắc',
      patterns: [
        'tây bắc', 'tay bac', 'mù cang chải', 'mu cang chai', 'yên bái', 'yen bai', 'điện biên', 'dien bien', 'lai châu', 'lai chau', 'y tý'
      ]
    },
    {
      name: 'Miền Tây',
      patterns: [
        'miền tây', 'mien tay', 'cần thơ', 'can tho', '芹苴', 'chợ nổi cái răng',
        'bến tre', 'ben tre', 'an giang', 'châu đốc', 'chau doc',
        'đồng tháp', 'dong thap', 'tiền giang', 'tien giang', 'cà mau', 'ca mau', 'mekong delta', '湄公河'
      ]
    },
    {
      name: 'Kiên Giang',
      patterns: [
        'kiên giang', 'kien giang', 'nam du', 'rạch giá', 'hà tiên'
      ]
    },
    {
      name: 'Đồng Nai',
      patterns: [
        'đồng nai', 'dong nai', 'long thành', 'long thanh', '隆城', 'biên hòa', 'nam cát tiên'
      ]
    },
    {
      name: 'Lý Sơn',
      patterns: [
        'lý sơn', 'ly son', 'quảng ngãi', 'quang ngai', '李山岛'
      ]
    }
  ];

  // Dish names containing a city name that should NOT trigger that city by themselves
  const DISH_NOISE_REGEX = /(?:bún\s*bò\s*huế|bun\s*bo\s*hue|顺化河粉|順化河粉|顺化牛肉粉|順化牛肉粉|phở\s*hà\s*nội|pho\s*ha\s*noi|bún\s*chả\s*hà\s*nội|cơm\s*tấm\s*sài\s*gòn|mì\s*quảng|bánh\s*mì\s*hội\s*an)/giu;

  // Strip Weibo / Xiaohongshu author IP location lines (e.g. "📍 发布于 浙江", "📍 北京")
  const IP_FOOTER_REGEX = /📍\s*(?:发布于|發佈於|IP属地|IP屬地)?\s*(?:中国|中國)?(?:北京|上海|广东|廣東|浙江|江苏|江蘇|福建|四川|湖北|湖南|河南|河北|山东|山東|山西|陕西|陝西|安徽|江西|广西|廣西|云南|雲南|贵州|貴州|辽宁|遼寧|吉林|黑龙江|黑龍江|重庆|重慶|天津|香港|澳门|澳門|台湾|台灣|越南)\b/gu;

  function normalizeTextForMatch(rawText) {
    if (!rawText || typeof rawText !== 'string') return '';
    let text = rawText;
    try {
      // Convert fancy math italic/bold Unicode letters (e.g. 𝑷𝒉ú 𝑸𝒖ố𝒄) to standard letters
      text = text.normalize('NFKC');
    } catch (_) {}
    text = text.replace(IP_FOOTER_REGEX, ' ');
    text = text.replace(DISH_NOISE_REGEX, ' ');
    return text.toLowerCase();
  }

  function detectProvincesFromText(text) {
    const normalized = normalizeTextForMatch(text);
    if (!normalized.trim()) return [];

    const matches = [];
    for (const rule of LOCATION_RULES) {
      let firstIdx = -1;
      for (const pat of rule.patterns) {
        if (typeof pat === 'string') {
          const idx = normalized.indexOf(pat);
          if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
            firstIdx = idx;
          }
        } else if (pat instanceof RegExp) {
          const m = normalized.match(pat);
          if (m && typeof m.index === 'number' && (firstIdx === -1 || m.index < firstIdx)) {
            firstIdx = m.index;
          }
        }
      }
      if (firstIdx !== -1) {
        matches.push({ name: rule.name, index: firstIdx });
      }
    }

    // Order by first mention in text so the primary destination appears first
    matches.sort((a, b) => a.index - b.index);
    return matches.map(m => m.name);
  }

  function parseProvinces(value) {
    const rawList = Array.isArray(value)
      ? value
      : (typeof value === 'string' ? value.split(/[,;|/]+/) : []);

    const result = [];
    const seen = new Set();
    for (const item of rawList) {
      const clean = String(item || '').trim();
      if (!clean || clean.toLowerCase() === 'không rõ') continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(clean);
      }
    }
    return result;
  }

  function formatProvinces(value) {
    return parseProvinces(value).join(', ');
  }

  function detectProvincesFromPost(post) {
    if (!post) return [];
    const combined = [
      post.desc || '',
      post.englishCaption || '',
      post.notes || '',
      post.folderName || ''
    ].filter(Boolean).join('\n');
    return detectProvincesFromText(combined);
  }

  function getPostProvinces(post) {
    if (!post) return [];
    const fromArray = parseProvinces(post.provinces);
    if (fromArray.length > 0) return fromArray;
    const fromString = parseProvinces(post.province);
    if (fromString.length > 0) return fromString;
    return detectProvincesFromPost(post);
  }

  const LocationTagger = {
    POPULAR_PROVINCES,
    LOCATION_RULES,
    detectProvincesFromText,
    detectProvincesFromPost,
    parseProvinces,
    formatProvinces,
    getPostProvinces
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = LocationTagger;
  }
  if (typeof root !== 'undefined') {
    root.LocationTagger = LocationTagger;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
