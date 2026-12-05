import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  Gift,
  Music2,
  Trash2,
  X,
} from 'lucide-react';
import type { GalleryCollection, VideoItem } from '../types/gallery';
import {
  formatBytes,
  formatCompactCount,
  formatDuration,
  isSafeExternalHref,
} from '../utils/tiktokRules';

interface VideoLightboxModalProps {
  video: VideoItem | null;
  collections: GalleryCollection[];
  onClose: () => void;
  onUpdateVideo: (
    id: string,
    patch: Partial<Pick<VideoItem, 'title' | 'collectionId' | 'favorite' | 'notes'>>
  ) => Promise<void>;
  onDeleteVideo: (video: VideoItem) => Promise<void>;
  onPrepareAsGift?: (video: VideoItem) => void;
}

export const VideoLightboxModal: React.FC<VideoLightboxModalProps> = ({
  video,
  collections,
  onClose,
  onUpdateVideo,
  onDeleteVideo,
  onPrepareAsGift,
}) => {
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [savedIndicator, setSavedIndicator] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (video) {
      setNotesDraft(video.notes || '');
      setConfirmingDelete(false);
      setSavedIndicator(false);
    }
  }, [video]);

  useEffect(() => {
    if (!video) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [video, onClose]);

  if (!video) return null;

  const handleSaveNotes = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNotes(true);
    try {
      await onUpdateVideo(video.id, { notes: notesDraft });
      setSavedIndicator(true);
      setTimeout(() => setSavedIndicator(false), 2000);
    } finally {
      setSavingNotes(false);
    }
  };

  const formattedDate = new Date(video.createdAt).toLocaleDateString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lightbox-video-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-4xl max-h-[92vh] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden flex flex-col md:flex-row"
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="סגור נגן וידאו"
          className="absolute top-3 left-3 z-20 w-9 h-9 rounded-full bg-zinc-900/80 text-white hover:bg-zinc-950 flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Right / Top: 9:16 Stark Black Video Stage */}
        <div className="md:w-[44%] bg-[#050505] flex items-center justify-center max-h-[52vh] md:max-h-[90vh]">
          <video
            key={video.videoUrl}
            src={video.videoUrl}
            poster={video.coverUrl || undefined}
            controls
            autoPlay
            playsInline
            className="h-full max-h-[52vh] md:max-h-[88vh] w-auto object-contain"
          />
        </div>

        {/* Left / Bottom: Inspector & Actions */}
        <div className="flex-1 p-5 sm:p-6 overflow-y-auto flex flex-col justify-between gap-6">
          <div className="space-y-5">
            {/* Creator & Unboxed Metadata */}
            <div>
              <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="font-mono-tabular font-medium text-zinc-800 dark:text-zinc-200" dir="ltr">
                  @{video.authorHandle}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formattedDate}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{formatDuration(video.durationSec)}</span>
                <span aria-hidden="true">·</span>
                <span dir="ltr" className="font-mono-tabular">
                  {formatBytes(video.fileSizeBytes)}
                </span>
              </div>

              <h2
                id="lightbox-video-title"
                className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-zinc-50 mt-2 leading-snug"
              >
                {video.title}
              </h2>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2.5 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="font-mono-tabular">
                  {formatCompactCount(video.playCount)} צפיות
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  {formatCompactCount(video.likeCount)} לייקים
                </span>
                {video.musicTitle && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 truncate max-w-xs">
                      <Music2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{video.musicTitle}</span>
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Primary Actions Bar */}
            <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <a
                href={`${video.videoUrl}?download=1`}
                download
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>שמור קובץ MP4 למחשב</span>
              </a>

              {onPrepareAsGift && (
                <button
                  type="button"
                  onClick={() => {
                    onPrepareAsGift(video);
                    onClose();
                  }}
                  className="px-3.5 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Gift className="w-4 h-4 shrink-0" />
                  <span>הכן כמתנה אישית ללייב</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onUpdateVideo(video.id, { favorite: !video.favorite })}
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
                  video.favorite
                    ? 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                    : 'border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                }`}
              >
                <Bookmark className={`w-4 h-4 ${video.favorite ? 'fill-current' : ''}`} />
                <span>{video.favorite ? 'שמור במועדפים' : 'הוסף למועדפים'}</span>
              </button>

              {isSafeExternalHref(video.sourceUrl) && (
                <a
                  href={video.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span>מקור בטיקטוק</span>
                </a>
              )}
            </div>

            {/* Collection Switcher */}
            <div>
              <label
                htmlFor="lightbox-collection-select"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                קטגוריה
              </label>
              <div className="relative">
                <select
                  id="lightbox-collection-select"
                  value={video.collectionId}
                  onChange={(e) =>
                    onUpdateVideo(video.id, { collectionId: e.target.value })
                  }
                  className="w-full h-10 pr-3.5 pl-9 appearance-none text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600 cursor-pointer"
                >
                  {collections.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
              </div>
            </div>

            {/* Personal Notes Editor */}
            <form onSubmit={handleSaveNotes} className="space-y-2">
              <label
                htmlFor="lightbox-notes-textarea"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                הערות אישיות ורפרנסים
              </label>
              <textarea
                id="lightbox-notes-textarea"
                rows={3}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                placeholder="רשום מה אהבת בסרטון: קצב עריכה, הוק פתיחה, סאונד או רעיון לתסריט..."
                className="w-full p-3 text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600 resize-none"
              />
              <div className="flex items-center justify-between">
                <button
                  type="submit"
                  disabled={savingNotes}
                  className="px-3.5 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity whitespace-nowrap cursor-pointer"
                >
                  {savingNotes ? 'שומר...' : 'שמור הערות'}
                </button>
                {savedIndicator && (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                    <Check className="w-3.5 h-3.5" />
                    <span>נשמר</span>
                  </span>
                )}
              </div>
            </form>
          </div>

          {/* Delete Footer */}
          <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="text-xs text-zinc-400 font-mono-tabular" dir="ltr">
              ID: {video.tiktokId}
            </span>

            {confirmingDelete ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-red-600 dark:text-red-400">
                  למחוק לצמיתות מהגלריה?
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await onDeleteVideo(video);
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  כן, מחק
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  className="px-2.5 py-1.5 rounded-lg text-xs text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap cursor-pointer"
                >
                  ביטול
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>מחק סרטון מהגלריה</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
