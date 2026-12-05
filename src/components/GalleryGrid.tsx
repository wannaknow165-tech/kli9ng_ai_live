import React, { useRef, useState } from 'react';
import {
  Bookmark,
  Download,
  Film,
  Play,
  Trash2,
} from 'lucide-react';
import type { GalleryCollection, VideoItem, ViewMode } from '../types/gallery';
import {
  formatBytes,
  formatCompactCount,
  formatDuration,
} from '../utils/tiktokRules';

interface GalleryGridProps {
  videos: VideoItem[];
  collections: GalleryCollection[];
  viewMode: ViewMode;
  onSelectVideo: (video: VideoItem) => void;
  onToggleFavorite: (video: VideoItem) => void;
  onDeleteVideo: (video: VideoItem) => void;
  onFocusDownloadInput: () => void;
  hasActiveSearchOrFilter: boolean;
  onResetFilters: () => void;
}

interface VideoCardProps {
  video: VideoItem;
  collectionName: string;
  onSelect: () => void;
  onToggleFavorite: () => void;
}

const VideoGalleryCard: React.FC<VideoCardProps> = ({
  video,
  collectionName,
  onSelect,
  onToggleFavorite,
}) => {
  const [imgBroken, setImgBroken] = useState(false);
  const [isHovering, setIsHovering] = useState(false);
  const previewRef = useRef<HTMLVideoElement | null>(null);

  const handleMouseEnter = () => {
    setIsHovering(true);
    if (previewRef.current) {
      previewRef.current.currentTime = 0;
      previewRef.current.play().catch(() => undefined);
    }
  };

  const handleMouseLeave = () => {
    setIsHovering(false);
    if (previewRef.current) {
      previewRef.current.pause();
    }
  };

  return (
    <article
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className="group flex flex-col bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden transition-transform duration-150 hover:-translate-y-0.5"
    >
      {/* 9:16 Vertical Media Viewport */}
      <div className="relative aspect-[9/16] w-full bg-zinc-900 overflow-hidden">
        {video.coverUrl && !imgBroken ? (
          <img
            src={video.coverUrl}
            alt={video.title}
            referrerPolicy="no-referrer"
            loading="lazy"
            onError={() => setImgBroken(true)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center p-6 text-center bg-gradient-to-b from-zinc-800 to-zinc-950 text-zinc-300">
            <Film className="w-8 h-8 mb-3 text-zinc-500" />
            <p className="text-xs font-medium line-clamp-3">{video.title}</p>
          </div>
        )}

        {/* Muted Hover Video Preview */}
        <video
          ref={previewRef}
          src={video.videoUrl}
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
            isHovering ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Measured Contrast Scrim */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent"
        />

        {/* Full-Cover Play Action Button */}
        <button
          type="button"
          onClick={onSelect}
          aria-label={`נגן סרטון: ${video.title}`}
          className="absolute inset-0 z-10 flex items-center justify-center focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-rose-500 cursor-pointer"
        >
          <span className="w-12 h-12 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
            <Play className="w-5 h-5 fill-current ml-0.5" />
          </span>
        </button>

        {/* Top-Left Favorite Action */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite();
          }}
          aria-label={
            video.favorite
              ? `הסר ממועדפים: ${video.title}`
              : `שמור במועדפים: ${video.title}`
          }
          className={`absolute top-3 left-3 z-20 w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            video.favorite
              ? 'bg-rose-600 text-white'
              : 'bg-black/55 text-white/90 hover:bg-black/80'
          }`}
        >
          <Bookmark className={`w-4 h-4 ${video.favorite ? 'fill-current' : ''}`} />
        </button>

        {/* Bottom Overlay Unboxed Metadata */}
        <div className="pointer-events-none absolute bottom-3 inset-x-3.5 z-10 flex items-center justify-between text-xs text-zinc-100 font-mono-tabular">
          <span dir="ltr">@{video.authorHandle}</span>
          <span>{formatDuration(video.durationSec)}</span>
        </div>
      </div>

      {/* Card Caption & Unboxed Metadata (Zero-Pill) */}
      <div className="p-4 flex-1 flex flex-col justify-between gap-2.5">
        <div>
          <button
            type="button"
            onClick={onSelect}
            className="text-right font-medium text-sm text-zinc-900 dark:text-zinc-100 hover:text-rose-600 dark:hover:text-rose-400 line-clamp-2 leading-snug transition-colors cursor-pointer"
          >
            {video.title}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/80 text-xs text-zinc-500 dark:text-zinc-400">
          <div className="flex items-center gap-1.5 truncate">
            <span className="truncate">{collectionName}</span>
            <span aria-hidden="true">·</span>
            <span dir="ltr" className="font-mono-tabular shrink-0">
              {formatBytes(video.fileSizeBytes)}
            </span>
          </div>

          <a
            href={`${video.videoUrl}?download=1`}
            download
            aria-label={`הורד קובץ MP4 למחשב: ${video.title}`}
            className="p-1.5 -m-1.5 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>
    </article>
  );
};

export const GalleryGrid: React.FC<GalleryGridProps> = ({
  videos,
  collections,
  viewMode,
  onSelectVideo,
  onToggleFavorite,
  onDeleteVideo,
  onFocusDownloadInput,
  hasActiveSearchOrFilter,
  onResetFilters,
}) => {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const getCollectionName = (id: string) =>
    collections.find((c) => c.id === id)?.name || 'כללי';

  if (videos.length === 0) {
    return (
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-12 text-center">
        <div className="w-12 h-12 rounded-2xl bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 flex items-center justify-center mx-auto mb-4">
          <Film className="w-6 h-6" />
        </div>
        <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {hasActiveSearchOrFilter
            ? 'לא נמצאו סרטונים התואמים לסינון הנוכחי'
            : 'הגלריה שלך מוכנה לסרטון הראשון'}
        </h2>
        <p className="text-sm text-zinc-500 dark:text-zinc-400 max-w-md mx-auto mt-1.5">
          {hasActiveSearchOrFilter
            ? 'נסה לנקות את מילות החיפוש או לעבור לתצוגת "כל הסרטונים".'
            : 'הדבק קישור של סרטון טיקטוק בשורת ההורדה למעלה כדי להוריד ולשמור אותו בגלריה.'}
        </p>
        <div className="mt-5">
          {hasActiveSearchOrFilter ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 hover:opacity-90 transition-opacity whitespace-nowrap"
            >
              נקה סינון והצג הכל
            </button>
          ) : (
            <button
              type="button"
              onClick={onFocusDownloadInput}
              className="px-4 py-2 rounded-lg text-sm font-medium bg-rose-600 text-white hover:bg-rose-700 transition-colors whitespace-nowrap"
            >
              הדבק קישור להורדה
            </button>
          )}
        </div>
      </div>
    );
  }

  if (viewMode === 'table') {
    return (
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-sm">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 text-xs text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="py-3 px-4 font-medium">סרטון ויוצר</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">קטגוריה</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap text-left">משך</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap text-left">צפיות</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap text-left">נפח</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap text-left">פעולות</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {videos.map((video) => (
                <tr
                  key={video.id}
                  className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 transition-colors"
                >
                  <td className="py-2.5 px-4 max-w-md">
                    <button
                      type="button"
                      onClick={() => onSelectVideo(video)}
                      className="flex items-center gap-3 text-right group cursor-pointer min-w-0"
                    >
                      <div className="w-9 h-12 rounded-md bg-zinc-900 overflow-hidden shrink-0 relative">
                        {video.coverUrl ? (
                          <img
                            src={video.coverUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Film className="w-4 h-4 text-zinc-500 m-auto mt-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-zinc-900 dark:text-zinc-100 group-hover:text-rose-600 dark:group-hover:text-rose-400 truncate max-w-xs sm:max-w-sm">
                          {video.title}
                        </p>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 font-mono-tabular" dir="ltr">
                          @{video.authorHandle}
                        </p>
                      </div>
                    </button>
                  </td>
                  <td className="py-2.5 px-4 text-xs text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                    {getCollectionName(video.collectionId)}
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular text-xs text-zinc-600 dark:text-zinc-400 text-left whitespace-nowrap">
                    {formatDuration(video.durationSec)}
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular text-xs text-zinc-600 dark:text-zinc-400 text-left whitespace-nowrap">
                    {formatCompactCount(video.playCount)}
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular text-xs text-zinc-600 dark:text-zinc-400 text-left whitespace-nowrap">
                    {formatBytes(video.fileSizeBytes)}
                  </td>
                  <td className="py-2.5 px-4 text-left whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectVideo(video)}
                        aria-label={`נגן ${video.title}`}
                        className="p-2 rounded-lg text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <Play className="w-4 h-4" />
                      </button>
                      <a
                        href={`${video.videoUrl}?download=1`}
                        download
                        aria-label={`הורד קובץ ${video.title}`}
                        className="p-2 rounded-lg text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                      {confirmDeleteId === video.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteVideo(video);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-600 text-white hover:bg-red-700 whitespace-nowrap"
                        >
                          אשר מחיקה
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(video.id)}
                          aria-label={`מחק ${video.title}`}
                          className="p-2 rounded-lg text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
      {videos.map((video) => (
        <VideoGalleryCard
          key={video.id}
          video={video}
          collectionName={getCollectionName(video.collectionId)}
          onSelect={() => onSelectVideo(video)}
          onToggleFavorite={() => onToggleFavorite(video)}
        />
      ))}
    </div>
  );
};
