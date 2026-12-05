export interface GalleryCollection {
  id: string;
  name: string;
  isSystem?: boolean;
}

export interface VideoItem {
  id: string;
  tiktokId: string;
  sourceUrl: string;
  title: string;
  authorHandle: string;
  authorName: string;
  durationSec: number;
  fileSizeBytes: number;
  playCount: number;
  likeCount: number;
  musicTitle: string;
  videoUrl: string;
  coverUrl: string;
  collectionId: string;
  favorite: boolean;
  notes: string;
  createdAt: string;
  isSeed?: boolean;
}

export interface GalleryStats {
  totalVideos: number;
  totalBytes: number;
  favoritesCount: number;
}

export interface GalleryResponse {
  videos: VideoItem[];
  collections: GalleryCollection[];
  stats: GalleryStats;
}

export type SortOption = 'newest' | 'most_viewed' | 'longest' | 'largest';
export type ViewMode = 'grid' | 'table';
