import type { SortOption, VideoItem } from '../types/gallery';

const ALLOWED_TIKTOK_HOSTS = new Set([
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
  'vm.tiktok.com',
  'vt.tiktok.com',
]);

const ALLOWED_MEDIA_DOMAIN_SUFFIXES = [
  '.tiktokcdn.com',
  '.tiktokcdn-us.com',
  '.tiktokcdn-eu.com',
  '.tikwm.com',
  '.byteoversea.com',
  '.ibytedtos.com',
  '.muscdn.com',
  '.tiktokv.com',
  '.ttwstatic.com',
];

const EXACT_ALLOWED_MEDIA_HOSTS = new Set([
  'tikwm.com',
  'www.tikwm.com',
]);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export interface ParsedTikTokUrlResult {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
}

function isIpOrPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.startsWith('[') ||
    lower.includes(':')
  ) {
    return true;
  }

  // Reject any raw IPv4 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    return true;
  }

  // Reject numeric/octal/hex IPv4 tricks (e.g. 2130706433 or 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(lower)) {
    return true;
  }

  return false;
}

/**
 * Extracts and validates a TikTok video link from user input (including share text).
 */
export function parseAndValidateTikTokUrl(rawInput: string): ParsedTikTokUrlResult {
  const trimmed = (rawInput ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'נא להדביק קישור לסרטון טיקטוק בשדה ההורדה.',
    };
  }

  if (trimmed.length > 1000) {
    return {
      valid: false,
      error: 'הקישור שהוזן ארוך מדי.',
    };
  }

  // Extract https?:// URL if pasted from TikTok mobile share text, or prepend https:// if bare tiktok domain
  let candidate = trimmed;
  const embeddedUrlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (embeddedUrlMatch) {
    candidate = embeddedUrlMatch[0];
  } else if (/^(?:www\.|m\.|vm\.|vt\.)?tiktok\.com\//i.test(trimmed)) {
    candidate = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      error: 'כתובת הקישור אינה תקינה. נא להזין קישור מלא לסרטון טיקטוק.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      error: 'פרוטוקול הקישור אינו נתמך. נא להשתמש בקישור https של טיקטוק.',
    };
  }

  if (parsed.username || parsed.password || parsed.port) {
    return {
      valid: false,
      error: 'קישור לא חוקי — נא להזין קישור רגיל לסרטון טיקטוק.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (isIpOrPrivateHost(host) || !ALLOWED_TIKTOK_HOSTS.has(host)) {
    return {
      valid: false,
      error: 'ניתן להוריד סרטונים מדומיין רשמי של TikTok בלבד (tiktok.com / vm.tiktok.com).',
    };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '') {
    return {
      valid: false,
      error: 'יש להזין קישור ישיר לסרטון טיקטוק ולא לדף הבית.',
    };
  }

  // On www.tiktok.com / tiktok.com / m.tiktok.com, ensure it points to a video/photo/t shortlink rather than just a profile
  if (host === 'tiktok.com' || host === 'www.tiktok.com' || host === 'm.tiktok.com') {
    const isDirectVideoPath =
      /\/(?:video|photo)\/\d+/i.test(cleanPath) ||
      /^\/t\/[A-Za-z0-9_-]+/i.test(cleanPath) ||
      /^\/v\/\d+/i.test(cleanPath);
    if (!isDirectVideoPath) {
      return {
        valid: false,
        error: 'נראה שזהו קישור לפרופיל או לעמוד כללי. הדבק קישור ישיר לסרטון ספציפי.',
      };
    }
  }

  parsed.protocol = 'https:';
  parsed.hash = '';

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
  };
}

/**
 * Validates resolved CDN video/cover URLs before the backend downloads bytes (SSRF guard).
 */
export function isAllowedMediaDownloadUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }

  if (parsed.username || parsed.password || parsed.port) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (isIpOrPrivateHost(host)) {
    return false;
  }

  if (EXACT_ALLOWED_MEDIA_HOSTS.has(host)) {
    return true;
  }

  return ALLOWED_MEDIA_DOMAIN_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function isValidSafeId(id: string): boolean {
  return typeof id === 'string' && SAFE_ID_PATTERN.test(id);
}

export function isSafeExternalHref(url: string): boolean {
  const check = parseAndValidateTikTokUrl(url);
  return check.valid;
}

export interface GalleryFilterCriteria {
  collectionId: string; // 'all' | 'favorites' | specific collection id
  searchQuery: string;
  sortBy: SortOption;
}

export function filterAndSortVideos(
  videos: VideoItem[],
  criteria: GalleryFilterCriteria
): VideoItem[] {
  const query = criteria.searchQuery.trim().toLowerCase();

  const filtered = videos.filter((video) => {
    if (criteria.collectionId === 'favorites' && !video.favorite) {
      return false;
    } else if (
      criteria.collectionId !== 'all' &&
      criteria.collectionId !== 'favorites' &&
      video.collectionId !== criteria.collectionId
    ) {
      return false;
    }

    if (query) {
      const haystack = [
        video.title,
        video.authorHandle,
        video.authorName,
        video.notes,
        video.musicTitle,
        video.tiktokId,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (criteria.sortBy) {
      case 'most_viewed':
        return b.playCount - a.playCount;
      case 'longest':
        return b.durationSec - a.durationSec;
      case 'largest':
        return b.fileSizeBytes - a.fileSizeBytes;
      case 'newest':
      default:
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    }
  });

  return sorted;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCompactCount(count: number): string {
  const safe = Math.max(0, Number.isFinite(count) ? count : 0);
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}K`;
  }
  return String(safe);
}
