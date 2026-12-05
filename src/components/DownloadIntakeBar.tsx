import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  Link2,
  Loader2,
  Play,
} from 'lucide-react';
import type { GalleryCollection, VideoItem } from '../types/gallery';
import { parseAndValidateTikTokUrl } from '../utils/tiktokRules';

interface DownloadIntakeBarProps {
  collections: GalleryCollection[];
  defaultCollectionId: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onDownloadSuccess: (item: VideoItem, alreadyExisted: boolean) => void;
  onOpenVideo: (item: VideoItem) => void;
}

export const DownloadIntakeBar: React.FC<DownloadIntakeBarProps> = ({
  collections,
  defaultCollectionId,
  inputRef,
  onDownloadSuccess,
  onOpenVideo,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [selectedCollection, setSelectedCollection] = useState(
    defaultCollectionId !== 'all' && defaultCollectionId !== 'favorites'
      ? defaultCollectionId
      : collections[0]?.id || 'replace'
  );
  const [isDownloading, setIsDownloading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastDownloaded, setLastDownloaded] = useState<{
    item: VideoItem;
    alreadyExisted: boolean;
  } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDownloading) return;

    setErrorMessage(null);
    setLastDownloaded(null);

    const validation = parseAndValidateTikTokUrl(urlInput);
    if (!validation.valid) {
      setErrorMessage(validation.error || 'כתובת הקישור אינה תקינה.');
      return;
    }

    setIsDownloading(true);
    try {
      const response = await fetch('/api/videos/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: urlInput,
          collectionId: selectedCollection,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || 'ההורדה נכשלה. בדוק את הקישור ונסה שנית.');
      }

      const item = payload.item as VideoItem;
      const alreadyExisted = Boolean(payload.alreadyExisted);
      setUrlInput('');
      setLastDownloaded({ item, alreadyExisted });
      onDownloadSuccess(item, alreadyExisted);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'שגיאה בלתי צפויה בעת הורדת הסרטון.'
      );
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <section
      aria-labelledby="download-heading"
      className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-6"
    >
      <div className="mb-4">
        <h1
          id="download-heading"
          className="font-display text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 [text-wrap:balance]"
        >
          הורדת סרטון מקור מטיקטוק לגלריה
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-1">
          הדבק קישור של סרטון מתנה מטיקטוק ובחר לאיזו משלוש הקטגוריות לשייך אותו.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        <div className="flex flex-col lg:flex-row items-stretch gap-3">
          {/* URL Input */}
          <div className="relative flex-1 min-w-0">
            <label htmlFor="tiktok-url-input" className="sr-only">
              כתובת קישור לסרטון טיקטוק
            </label>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3.5 text-zinc-400">
              <Link2 className="w-4 h-4" />
            </div>
            <input
              ref={inputRef}
              id="tiktok-url-input"
              type="url"
              dir="ltr"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              disabled={isDownloading}
              placeholder="https://www.tiktok.com/@creator/video/..."
              className="w-full h-12 pr-10 pl-4 text-left text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-600 focus:border-transparent disabled:opacity-60 transition-shadow"
            />
          </div>

          {/* Target Predefined Category Selector */}
          <div className="relative sm:w-64 shrink-0">
            <label htmlFor="target-collection-select" className="sr-only">
              שיוך לקטגוריה
            </label>
            <select
              id="target-collection-select"
              value={selectedCollection}
              onChange={(e) => setSelectedCollection(e.target.value)}
              disabled={isDownloading}
              className="w-full h-12 pr-3.5 pl-9 appearance-none text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600 disabled:opacity-60 cursor-pointer"
            >
              {collections.map((col) => (
                <option key={col.id} value={col.id}>
                  קטגוריה: {col.name}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
          </div>

          {/* Primary Download CTA */}
          <button
            type="submit"
            disabled={isDownloading}
            className="h-12 px-6 rounded-xl bg-rose-600 hover:bg-rose-700 active:scale-[0.99] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
          >
            {isDownloading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>מוריד לגלריה...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 shrink-0" />
                <span>הורד לגלריה</span>
              </>
            )}
          </button>
        </div>

        {/* Validation / Download Error State */}
        {errorMessage && (
          <div
            role="alert"
            className="flex items-center gap-2.5 text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl px-4 py-3"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Active Progress Banner */}
        {isDownloading && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 text-sm text-zinc-700 dark:text-zinc-300 bg-zinc-100 dark:bg-zinc-800/70 rounded-xl px-4 py-3"
          >
            <span className="flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 animate-spin text-rose-600 shrink-0" />
              <span>מחלץ וידאו מטיקטוק ושומר קובץ MP4 מקומי בשרת...</span>
            </span>
            <span className="text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
              עשוי להימשך מספר שניות
            </span>
          </div>
        )}

        {/* Success Feedback Banner */}
        {lastDownloaded && !isDownloading && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 text-sm text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 rounded-xl px-4 py-3"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">
                {lastDownloaded.alreadyExisted ? (
                  <>
                    הסרטון של{' '}
                    <span dir="ltr" className="font-mono-tabular font-medium">
                      @{lastDownloaded.item.authorHandle}
                    </span>{' '}
                    כבר שמור בגלריה שלך.
                  </>
                ) : (
                  <>
                    הסרטון של{' '}
                    <span dir="ltr" className="font-mono-tabular font-medium">
                      @{lastDownloaded.item.authorHandle}
                    </span>{' '}
                    הורד ונשמר בגלריה בהצלחה!
                  </>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onOpenVideo(lastDownloaded.item)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900 dark:text-emerald-200 hover:underline whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>נגן עכשיו</span>
            </button>
          </div>
        )}
      </form>
    </section>
  );
};
