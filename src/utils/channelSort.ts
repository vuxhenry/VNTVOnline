import type { Channel } from '../types';
import { rankChannelSources } from './sourceQuality';

/**
 * Authoritative VNTVOnline channel display order:
 * VTV -> VTVcab -> HTV & HTVC -> Phim & Giải trí -> Thể thao & Sự kiện -> Quốc tế -> Địa phương -> SCTV -> Thiếu nhi -> Radio
 */
export const CATEGORY_ORDER = [
  'VTV',
  'VTVcab',
  'HTV & HTVC',
  'Phim & Giải trí',
  'Thể thao & Sự kiện',
  'Quốc tế',
  'Địa phương',
  'SCTV',
  'Thiếu nhi',
  'Radio'
] as const;

const CATEGORY_INDEX = new Map<string, number>(CATEGORY_ORDER.map((c, i) => [c, i]));

const VI_COLLATOR = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

/**
 * Detects adult / 18+ channels from title, id, category, tvgId, or URL so they stay strictly hidden
 * until the user unlocks Private/18+ channels with PIN inside Settings.
 */
export function isAdultChannel(
  ch: Pick<Channel, 'id' | 'title' | 'category' | 'tvgId' | 'isPrivate' | 'sources'>
): boolean {
  if (ch.isPrivate) return true;
  if (ch.category && ch.category.startsWith('🔒')) return true;
  const hay = [
    ch.id || '',
    ch.title || '',
    ch.category || '',
    ch.tvgId || '',
    ...(ch.sources || []).map((s) => s.url || '')
  ].join(' ');
  return /adultiptv|mycamtv|iptvxxx|fasterwebtv|\badult\b|18\+|\bxxx\b|\bporn(?:star|hub)?\b|\bsex(?:y)?\b|\bplayboy\b|\bbrazzers\b|\bhustler\b|\bdorcel\b|\bredlight\b|\bpenthouse\b|\berotic\b|\bnsfw\b|\blive\s*cams?\b|\bmilf\b|\bblowjob\b|\bhardcore\b|\bfetish\b|\blesbian\b|\bcuckold\b|\bthreesome\b|\bgangbang\b|\bbig\s*(?:ass|dick|tits)\b|\bhentai\b|\bxvideos\b|\bxnxx\b|người\s*lớn|nguoi\s*lon/i.test(
    hay
  );
}

/**
 * Excludes unwanted event/commentator/CCTV/TV360 prefix channels ("BLV", "Sự kiện", "CCTV", "TV360").
 */
export function isBlockedChannelTitle(title: string): boolean {
  const t = (title || '').trim();
  if (!t) return true;
  return /^(?:blv|sự\s*kiện|su\s*kien|cctv|tv360)(?:$|[\s+\-_.:0-9])/i.test(t);
}

export function normalizeChannelCategory(rawCategory: string, title: string): string {
  // Preserve explicit custom private playlist category labels
  if (rawCategory && rawCategory.startsWith('🔒')) return rawCategory;

  const g = (rawCategory || '').toLowerCase();
  const t = (title || '').trim().toLowerCase();

  if (
    g.includes('radio') ||
    /^vov\b|^vov\d|^vovgt|^voh\b/.test(t) ||
    /\b(radio|talkradio)\b|\(fm\s*\d|am\s*\d+khz/i.test(t)
  ) {
    return 'Radio';
  }

  if (/^vtv\s*[1-9]\b|^vtv10\b|^vtv\s*cần thơ|^vtv\s*can tho|^vietnam today/.test(t)) {
    return 'VTV';
  }

  if (g.includes('vtvcab') || /^vtvcab\b|^on\s+(vie|phim|sports|movies|e\s*channel|o2tv|bibi|info|cine|style|homeshopping|music|football|trending|kids|golf|plus)/i.test(t)) {
    return 'VTVcab';
  }

  if (g.includes('htv') || /^htv\b|^htv\d|^htvc\b/.test(t)) {
    return 'HTV & HTVC';
  }

  if (g.includes('sctv') || /^sctv\b|^sctv\d/.test(t)) {
    return 'SCTV';
  }

  if (
    g.includes('thể thao') ||
    g.includes('fifa') ||
    g.includes('sự kiện') ||
    g.includes('sport') ||
    /^tv360\+|^sự kiện vtvprime|^k\+\s*sport/i.test(t) ||
    /\b(sport|sports|football|soccer|tennis|racing|golf|beinsport|espn|red bull|fifa|ufc|wwe)\b/i.test(t)
  ) {
    return 'Thể thao & Sự kiện';
  }

  if (
    g.includes('thiếu nhi') ||
    g.includes('kids') ||
    g.includes('animation') ||
    /thiếu nhi|kids|cartoon|bibi|cbeebies|babytv|babyfirst|baby shark|dreamworks|disney|nick|boomerang|anime|toon|duck tv/i.test(t)
  ) {
    return 'Thiếu nhi';
  }

  if (
    g.includes('phim') ||
    g.includes('movie') ||
    g.includes('cinema') ||
    g.includes('giải trí') ||
    g.includes('music') ||
    g.includes('âm nhạc') ||
    g.includes('in the box') ||
    g.includes('tvb') ||
    /phim|giải trí|ca nhạc|game show|vui vẻ|hbo|cinemax|box movie|box hits|hollywood|warner|cinemaworld|cinema|movie|film|drama|tvb|rakuten|pluto|mtv|vevo|music|stingray|trace|youtv|todaytv/i.test(t)
  ) {
    return 'Phim & Giải trí';
  }

  const isVietnameseLocal =
    /^(thvl|th\s+vĩnh long|vĩnh long|vinh long|antv|qpvn|hà nội|hanoi|cần thơ|can tho|đà nẵng|da nang|hải phòng|hai phong|thđt|đnrtv|ptq|btv|ctv|ltv|atv|tn\s*hd|tn1|bptv|kgtv|la34|thst|thbl|thtg|thtv|thdt|thlc|bdtv|qtv|ntv|ttv|thp|trt|drt|stv|ptv|ktv|qngtv|brt|btv|vtvgo|vietoday|vna tv|quochoi|quốc hội|nhân dân|ttxvn|vnews)\b/i.test(t) ||
    /đài ptth|báo và ptth|\bth\s+(vĩnh long|an giang|tây ninh|lâm đồng|cà mau|cần thơ|đồng nai|đồng tháp|bến tre|kiên giang|tiền giang|sóc trăng|bạc liêu|trà vinh|hậu giang|bình|quảng|khánh hòa|nghệ an|thanh hóa|hà nội|hải phòng|đà nẵng|sơn la|lào cai|tuyên quang|thái nguyên|phú thọ|bắc ninh|bắc giang|lạng sơn|điện biên|lai châu|hà tĩnh|huế|gia lai|đắk lắk|hưng yên|nam định|ninh bình|thái bình|hải dương|hà nam|cao bằng)/i.test(t);

  if (isVietnameseLocal) {
    return 'Địa phương';
  }

  if (
    g.includes('quốc tế') ||
    g.includes('documentary') ||
    g.includes('news') ||
    g.includes('korea') ||
    g.includes('china') ||
    g.includes('hàn quốc') ||
    g.includes('trung quốc') ||
    g.includes('thái lan') ||
    g.includes('free-tv') ||
    /\b(cnn|bbc|cnbc|nhk|kbs|arirang|discovery|axn|history|france\s*24|dw|euronews|bloomberg|al jazeera|cgtn|tv5|channel news asia|cna|afn|hgtv|outdoor|nat geo|animal planet|dmax|tiếng anh|international)\b/i.test(t)
  ) {
    return 'Quốc tế';
  }

  if (g.includes('địa phương') || g.includes('thiết yếu')) {
    return 'Địa phương';
  }

  // Foreign / unknown channels default to Quốc tế rather than polluting Địa phương
  return 'Quốc tế';
}

function getWithinCategoryRank(ch: Channel): number {
  const t = ch.title.trim().toLowerCase();
  const cat = ch.category;

  if (cat === 'VTV') {
    if (ch.id.toLowerCase() === 'vtv1' || /^vtv\s*1(?:\b|\s|$)/.test(t)) return 10;
    const m = t.match(/^vtv\s*(\d+)/);
    if (m) {
      const n = parseInt(m[1], 10);
      // Keep main VTV5 right before VTV5 Tây Nam Bộ / Tây Nguyên
      const subOffset = t.includes('tây nam') ? 1 : t.includes('tây nguyên') ? 2 : 0;
      return n * 10 + subOffset;
    }
    if (t.includes('cần thơ') || t.includes('can tho')) return 120;
    return 200;
  }

  if (cat === 'VTVcab') {
    const m = t.match(/^vtvcab\s*(\d+)/);
    if (m) return parseInt(m[1], 10) * 10;
    return 500;
  }

  if (cat === 'HTV & HTVC') {
    const m = t.match(/^htv\s*(\d+)/);
    if (m) return parseInt(m[1], 10) * 10;
    if (t.startsWith('htv key')) return 110;
    if (t.startsWith('htv thể thao') || t.startsWith('htv the thao')) return 120;
    if (t.startsWith('htvc')) return 200;
    return 300;
  }

  if (cat === 'Phim & Giải trí') {
    if (
      t.includes('việt nam') ||
      t.includes('viet nam') ||
      t.includes('phim') ||
      /^(hbo|cinemax|warner|hollywood|cinemaworld|box movie|box hits|tvb|giọng ca|music box)/i.test(t)
    ) {
      return 10;
    }
    return 100;
  }

  if (cat === 'Thể thao & Sự kiện') {
    if (/^tv360\+/.test(t)) return 10;
    if (/^sự kiện vtvprime|^vtvprime/.test(t)) return 20;
    if (t.includes('việt nam') || t.includes('on sports') || t.includes('htv') || t.includes('k+')) return 30;
    return 100;
  }

  if (cat === 'Quốc tế') {
    if (t.includes('việt nam') || t.includes('tiếng anh')) return 10;
    if (/^(cnn|bbc|cnbc|nhk|kbs|discovery|axn|history|france\s*24|dw|bloomberg|al jazeera|euronews|channel news asia|cgtn|tv5|arirang)\b/i.test(t)) {
      return 20;
    }
    return 100;
  }

  if (cat === 'Địa phương') {
    if (/^antv\b/.test(t)) return 10;
    if (/^qpvn\b/.test(t)) return 15;
    if (/^hà nội|^hanoi/.test(t)) return 20;
    if (/^thvl\s*\d/.test(t)) return 30;
    if (/^cần thơ|^can tho/.test(t)) return 40;
    if (/^đà nẵng|^da nang/.test(t)) return 45;
    return 100;
  }

  if (cat === 'SCTV') {
    const m = t.match(/^sctv\s*(\d+)/);
    if (m) return parseInt(m[1], 10) * 10;
    return 500;
  }

  if (cat === 'Thiếu nhi') {
    if (t.includes('việt nam') || /^(cartoon|bibi|disney|baby|nick|ebs)/i.test(t)) return 10;
    return 100;
  }

  if (cat === 'Radio') {
    if (/^vov\s*\d/.test(t)) return 10;
    if (/^vovgt/.test(t)) return 20;
    if (/^voh\b/.test(t)) return 30;
    return 100;
  }

  return 100;
}

/**
 * Normalizes categories and sorts channels strictly in the canonical order:
 * VTV -> VTVcab -> HTV & HTVC -> Phim & Giải trí -> Thể thao & Sự kiện -> Quốc tế -> Địa phương -> SCTV -> Thiếu nhi -> Radio
 */
export function sortChannelsByCategory(list: Channel[]): Channel[] {
  const normalized = list
    .filter((ch) => !isBlockedChannelTitle(ch.title))
    .map((ch) => {
      const adult = isAdultChannel(ch);
      return {
        ...ch,
        ...(adult ? { isPrivate: true } : {}),
        sources: rankChannelSources(ch.sources),
        category: adult
          ? ch.category && ch.category.startsWith('🔒')
            ? ch.category
            : '🔒 Adult 18+'
          : normalizeChannelCategory(ch.category, ch.title)
      };
    });

  normalized.sort((a, b) => {
    const aVtv1 = a.id.toLowerCase() === 'vtv1' || /^vtv\s*1(?:\b|\s|$)/i.test(a.title.trim());
    const bVtv1 = b.id.toLowerCase() === 'vtv1' || /^vtv\s*1(?:\b|\s|$)/i.test(b.title.trim());
    if (aVtv1 !== bVtv1) return aVtv1 ? -1 : 1;

    const ca = CATEGORY_INDEX.has(a.category) ? CATEGORY_INDEX.get(a.category)! : 99;
    const cb = CATEGORY_INDEX.has(b.category) ? CATEGORY_INDEX.get(b.category)! : 99;
    if (ca !== cb) return ca - cb;

    const ra = getWithinCategoryRank(a);
    const rb = getWithinCategoryRank(b);
    if (ra !== rb) return ra - rb;

    return VI_COLLATOR.compare(a.title, b.title);
  });

  return normalized.map((ch, idx) => ({
    ...ch,
    number: idx + 1
  }));
}
