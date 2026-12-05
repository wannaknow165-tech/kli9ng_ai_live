import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAndValidateTikTokUrl,
  isAllowedMediaDownloadUrl,
  isValidSafeId,
  filterAndSortVideos,
  formatDuration,
  formatBytes,
} from './tiktokRules';
import type { VideoItem } from '../types/gallery';

test('parseAndValidateTikTokUrl accepts standard and short TikTok video links', () => {
  const desktop = parseAndValidateTikTokUrl(
    'https://www.tiktok.com/@tiktok/video/7106594312292453675?is_from_webapp=1'
  );
  assert.equal(desktop.valid, true);
  assert.equal(
    desktop.normalizedUrl,
    'https://www.tiktok.com/@tiktok/video/7106594312292453675?is_from_webapp=1'
  );

  const mobileShare = parseAndValidateTikTokUrl(
    'תראו איזה סרטון אדיר! https://vm.tiktok.com/ZM8abc123/ שווה צפייה'
  );
  assert.equal(mobileShare.valid, true);
  assert.equal(mobileShare.normalizedUrl, 'https://vm.tiktok.com/ZM8abc123/');

  const bareDomain = parseAndValidateTikTokUrl('vt.tiktok.com/ZSY9xyz12/');
  assert.equal(bareDomain.valid, true);
  assert.equal(bareDomain.normalizedUrl, 'https://vt.tiktok.com/ZSY9xyz12/');
});

test('parseAndValidateTikTokUrl rejects empty, non-TikTok, profile-only, and SSRF targets', () => {
  assert.equal(parseAndValidateTikTokUrl('   ').valid, false);
  assert.equal(parseAndValidateTikTokUrl('https://youtube.com/watch?v=123').valid, false);
  assert.equal(parseAndValidateTikTokUrl('http://127.0.0.1:3000/api/gallery').valid, false);
  assert.equal(parseAndValidateTikTokUrl('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(parseAndValidateTikTokUrl('javascript:alert(1)').valid, false);
  assert.equal(parseAndValidateTikTokUrl('https://www.tiktok.com/').valid, false);
  assert.equal(parseAndValidateTikTokUrl('https://www.tiktok.com/@tiktok').valid, false);
});

test('isAllowedMediaDownloadUrl enforces strict HTTPS and TikTok CDN allowlist', () => {
  assert.equal(
    isAllowedMediaDownloadUrl('https://v16m-default.tiktokcdn-us.com/abc/video.mp4?x=1'),
    true
  );
  assert.equal(
    isAllowedMediaDownloadUrl('https://www.tikwm.com/video/media/hdplay/7106594312292453675.mp4'),
    true
  );
  assert.equal(
    isAllowedMediaDownloadUrl('http://v16m-default.tiktokcdn-us.com/abc/video.mp4'),
    false
  );
  assert.equal(isAllowedMediaDownloadUrl('https://127.0.0.1/video.mp4'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://localhost/video.mp4'), false);
  assert.equal(isAllowedMediaDownloadUrl('https://evil-tiktokcdn.com/video.mp4'), false);
});

test('isValidSafeId blocks path traversal characters', () => {
  assert.equal(isValidSafeId('tt_7106594312292453675'), true);
  assert.equal(isValidSafeId('../etc/passwd'), false);
  assert.equal(isValidSafeId('video/../../secret'), false);
  assert.equal(isValidSafeId(''), false);
});

test('filterAndSortVideos filters by collection, favorites, query, and sorts accurately', () => {
  const sample: VideoItem[] = [
    {
      id: 'v1',
      tiktokId: '101',
      sourceUrl: 'https://www.tiktok.com/@studio/video/101',
      title: 'מדריך עריכת צבע מהירה',
      authorHandle: 'studio.il',
      authorName: 'סטודיו עריכה',
      durationSec: 18,
      fileSizeBytes: 4_200_000,
      playCount: 15_000,
      likeCount: 1_200,
      musicTitle: 'Original Sound',
      videoUrl: '/api/media/video/v1',
      coverUrl: '/api/media/cover/v1',
      collectionId: 'editing',
      favorite: true,
      notes: 'מעולה לפתיח',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'v2',
      tiktokId: '102',
      sourceUrl: 'https://www.tiktok.com/@coffee/video/102',
      title: 'אספרסו בבוקר בטוקיו',
      authorHandle: 'coffee.craft',
      authorName: 'Coffee Craft',
      durationSec: 42,
      fileSizeBytes: 9_800_000,
      playCount: 250_000,
      likeCount: 31_000,
      musicTitle: 'Morning Jazz',
      videoUrl: '/api/media/video/v2',
      coverUrl: '/api/media/cover/v2',
      collectionId: 'trends',
      favorite: false,
      notes: '',
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ];

  const allNewest = filterAndSortVideos(sample, {
    collectionId: 'all',
    searchQuery: '',
    sortBy: 'newest',
  });
  assert.deepEqual(
    allNewest.map((v) => v.id),
    ['v2', 'v1']
  );

  const favOnly = filterAndSortVideos(sample, {
    collectionId: 'favorites',
    searchQuery: '',
    sortBy: 'newest',
  });
  assert.deepEqual(
    favOnly.map((v) => v.id),
    ['v1']
  );

  const searchNotes = filterAndSortVideos(sample, {
    collectionId: 'all',
    searchQuery: 'לפתיח',
    sortBy: 'newest',
  });
  assert.deepEqual(
    searchNotes.map((v) => v.id),
    ['v1']
  );

  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});
