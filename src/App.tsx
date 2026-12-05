/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Film,
  Gift,
  LayoutGrid,
  List,
  Menu,
  Moon,
  Plus,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { CharacterSwapStudio } from './components/CharacterSwapStudio';
import { DownloadIntakeBar } from './components/DownloadIntakeBar';
import { GalleryGrid } from './components/GalleryGrid';
import { Sidebar, type GiftCategoryFilter } from './components/Sidebar';
import { VideoLightboxModal } from './components/VideoLightboxModal';
import type {
  GalleryCollection,
  GalleryResponse,
  GalleryStats,
  SortOption,
  VideoItem,
  ViewMode,
} from './types/gallery';
import { filterAndSortVideos } from './utils/tiktokRules';

const CATEGORY_TITLES: Record<GiftCategoryFilter, string> = {
  all: 'כל המתנות',
  replace: 'החלפת דמות',
  join: 'צירוף דמות',
  ride: 'רכיבה על יצור או עצם',
};

export default function App() {
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [collections, setCollections] = useState<GalleryCollection[]>([]);
  const [stats, setStats] = useState<GalleryStats>({
    totalVideos: 0,
    totalBytes: 0,
    favoritesCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Workspace & Predefined Category State
  const [activeWorkspace, setActiveWorkspace] = useState<'gifts' | 'gallery'>('gifts');
  const [activeGiftCategory, setActiveGiftCategory] =
    useState<GiftCategoryFilter>('all');
  const [pendingGiftVideoId, setPendingGiftVideoId] = useState<string | null>(null);
  const [activeCollectionId, setActiveCollectionId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(true);

  const downloadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const recomputeStats = useCallback((list: VideoItem[]): GalleryStats => {
    return {
      totalVideos: list.length,
      totalBytes: list.reduce((sum, v) => sum + (v.fileSizeBytes || 0), 0),
      favoritesCount: list.filter((v) => v.favorite).length,
    };
  }, []);

  const fetchGallery = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/gallery');
      if (!res.ok) {
        throw new Error('לא ניתן היה לטעון את נתוני הגלריה מהשרת.');
      }
      const data = (await res.json()) as GalleryResponse;
      setVideos(data.videos);
      setCollections(data.collections);
      setStats(data.stats);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'שגיאה בטעינת הגלריה.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchGallery();
  }, [fetchGallery]);

  const handleDownloadSuccess = (newItem: VideoItem) => {
    setVideos((prev) => {
      const existingIdx = prev.findIndex((v) => v.id === newItem.id);
      const next =
        existingIdx >= 0
          ? prev.map((v, idx) => (idx === existingIdx ? newItem : v))
          : [newItem, ...prev];
      setStats(recomputeStats(next));
      return next;
    });
  };

  const handleUpdateVideo = async (
    id: string,
    patch: Partial<Pick<VideoItem, 'title' | 'collectionId' | 'favorite' | 'notes'>>
  ) => {
    const res = await fetch(`/api/videos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return;
    const { item } = (await res.json()) as { item: VideoItem };
    setVideos((prev) => {
      const next = prev.map((v) => (v.id === id ? item : v));
      setStats(recomputeStats(next));
      return next;
    });
  };

  const handleDeleteVideo = async (video: VideoItem) => {
    const res = await fetch(`/api/videos/${encodeURIComponent(video.id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    setVideos((prev) => {
      const next = prev.filter((v) => v.id !== video.id);
      setStats(recomputeStats(next));
      return next;
    });
    if (activeVideoId === video.id) {
      setActiveVideoId(null);
    }
  };

  const filteredVideos = useMemo(
    () =>
      filterAndSortVideos(videos, {
        collectionId: activeCollectionId,
        searchQuery,
        sortBy,
      }),
    [videos, activeCollectionId, searchQuery, sortBy]
  );

  const activeVideo = useMemo(
    () => videos.find((v) => v.id === activeVideoId) || null,
    [videos, activeVideoId]
  );

  const currentSectionLabel = useMemo(() => {
    if (activeCollectionId === 'all') return 'כל סרטוני המקור';
    if (activeCollectionId === 'favorites') return 'שמורים ומועדפים';
    return collections.find((c) => c.id === activeCollectionId)?.name || 'גלריית מקור';
  }, [activeCollectionId, collections]);

  const focusDownloadBar = () => {
    setActiveWorkspace('gallery');
    setTimeout(() => {
      downloadInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      downloadInputRef.current?.focus();
    }, 80);
  };

  return (
    <div id="top" className="min-h-screen flex bg-slate-50 dark:bg-[#050811] text-slate-950 dark:text-slate-100">
      {/* Workspace Right Sidebar (RTL) */}
      <Sidebar
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={setActiveWorkspace}
        activeGiftCategory={activeGiftCategory}
        onSelectGiftCategory={setActiveGiftCategory}
        stats={stats}
        activeGalleryFilter={activeCollectionId}
        onSelectGalleryFilter={setActiveCollectionId}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on right (start), Primary action on left (end) */}
        <header className="sticky top-0 z-30 h-16 px-4 sm:px-8 bg-slate-50 dark:bg-[#050811] border-b border-slate-200 dark:border-slate-800/90 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="פתח תפריט ניווט"
              className="lg:hidden p-2 -mr-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="מיקום בדשבורד" className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {activeWorkspace === 'gifts' ? 'כור מתנות לייב (3D + API)' : 'גלריית סרטוני מקור'}
              </span>
              <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeWorkspace === 'gifts'
                  ? CATEGORY_TITLES[activeGiftCategory]
                  : currentSectionLabel}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'עבור למצב בהיר' : 'עבור למצב כהה'}
              className="w-10 h-10 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4 text-cyan-400" /> : <Moon className="w-4 h-4" />}
            </button>

            {activeWorkspace === 'gifts' ? (
              <button
                type="button"
                onClick={() => setActiveWorkspace('gallery')}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white hover:bg-slate-100 dark:bg-[#0B1120] dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Film className="w-4 h-4 shrink-0 text-cyan-600 dark:text-cyan-400" />
                <span>גלריית סרטונים ({stats.totalVideos})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveWorkspace('gifts')}
                className="px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Gift className="w-4 h-4 shrink-0" />
                <span>כור מתנות לייב (3D)</span>
              </button>
            )}

            {activeWorkspace === 'gallery' && (
              <button
                type="button"
                onClick={focusDownloadBar}
                className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white hover:bg-slate-100 dark:bg-[#0B1120] dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>הורדת סרטון חדש</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 sm:px-8 py-5 sm:py-6 max-w-7xl w-full mx-auto space-y-6">
          {activeWorkspace === 'gifts' ? (
            <CharacterSwapStudio
              galleryVideos={videos}
              activeCategory={activeGiftCategory}
              onSelectCategory={setActiveGiftCategory}
              pendingGalleryTemplateVideoId={pendingGiftVideoId}
              onClearPendingGalleryVideo={() => setPendingGiftVideoId(null)}
              onGalleryNeedsRefresh={fetchGallery}
            />
          ) : (
            <>
              {/* Primary TikTok URL Download Bar */}
              <DownloadIntakeBar
                collections={collections}
                defaultCollectionId={activeCollectionId}
                inputRef={downloadInputRef}
                onDownloadSuccess={handleDownloadSuccess}
                onOpenVideo={(item) => setActiveVideoId(item.id)}
              />

          {/* Gallery Controls Toolbar */}
          <section aria-label="סינון ותצוגת גלריה" className="space-y-5">
            {/* 3 Predefined Categories Filter Bar inside Source Gallery */}
            <div
              role="group"
              aria-label="סינון סרטוני מקור לפי שלוש הקטגוריות"
              className="flex flex-wrap max-w-full gap-1 p-1 rounded-xl bg-zinc-200/70 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 w-fit"
            >
              {[
                { id: 'all', label: `כל הסרטונים (${videos.length})` },
                ...collections.map((c) => ({
                  id: c.id,
                  label: `${c.name} (${videos.filter((v) => v.collectionId === c.id).length})`,
                })),
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCollectionId(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    activeCollectionId === tab.id
                      ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              {/* Search Box */}
              <div className="relative flex-1 max-w-md">
                <label htmlFor="gallery-search-input" className="sr-only">
                  חיפוש בגלריה לפי כותרת, יוצר או הערה
                </label>
                <Search className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                <input
                  id="gallery-search-input"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="חיפוש לפי כותרת, @יוצר או הערות..."
                  className="w-full h-10 pr-10 pl-9 text-sm rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-rose-600"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="נקה חיפוש"
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Sort & View Switcher */}
              <div className="flex items-center justify-between sm:justify-end gap-3">
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-mono-tabular whitespace-nowrap">
                  מציג {filteredVideos.length} מתוך {stats.totalVideos}
                </span>

                <div className="relative">
                  <label htmlFor="gallery-sort-select" className="sr-only">
                    מיון סרטונים
                  </label>
                  <select
                    id="gallery-sort-select"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortOption)}
                    className="h-10 pr-3.5 pl-8 appearance-none text-xs font-medium rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-rose-600 cursor-pointer"
                  >
                    <option value="newest">מיון: החדשים ביותר</option>
                    <option value="most_viewed">מיון: הנצפים ביותר</option>
                    <option value="longest">מיון: הארוכים ביותר</option>
                    <option value="largest">מיון: נפח קובץ</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                </div>

                {/* Segmented View Control */}
                <div
                  role="group"
                  aria-label="מצב תצוגה"
                  className="inline-flex items-center p-1 rounded-xl bg-zinc-200/70 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
                >
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="תצוגת גלריה"
                    aria-pressed={viewMode === 'grid'}
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      viewMode === 'grid'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('table')}
                    aria-label="תצוגת טבלה צפופה"
                    aria-pressed={viewMode === 'table'}
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      viewMode === 'table'
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Loading / Error / Populated Gallery Grid */}
            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                {[0, 1, 2, 3].map((skeletonIdx) => (
                  <div
                    key={skeletonIdx}
                    className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden animate-pulse"
                  >
                    <div className="aspect-[9/16] bg-zinc-200 dark:bg-zinc-800" />
                    <div className="p-4 space-y-2.5">
                      <div className="h-4 bg-zinc-200 dark:bg-zinc-800 rounded w-4/5" />
                      <div className="h-3 bg-zinc-100 dark:bg-zinc-800/70 rounded w-1/2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-2xl p-6 text-center space-y-3"
              >
                <p className="text-sm font-medium text-red-700 dark:text-red-300">
                  {loadError}
                </p>
                <button
                  type="button"
                  onClick={fetchGallery}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 transition-colors"
                >
                  נסה לטעון שוב
                </button>
              </div>
            ) : (
              <GalleryGrid
                videos={filteredVideos}
                collections={collections}
                viewMode={viewMode}
                onSelectVideo={(video) => setActiveVideoId(video.id)}
                onToggleFavorite={(video) =>
                  handleUpdateVideo(video.id, { favorite: !video.favorite })
                }
                onDeleteVideo={handleDeleteVideo}
                onFocusDownloadInput={focusDownloadBar}
                hasActiveSearchOrFilter={
                  activeCollectionId !== 'all' || Boolean(searchQuery.trim())
                }
                onResetFilters={() => {
                  setActiveCollectionId('all');
                  setSearchQuery('');
                }}
              />
            )}
          </section>
            </>
          )}
        </main>
      </div>

      {/* Fullscreen Video Lightbox & Inspector */}
      <VideoLightboxModal
        video={activeVideo}
        collections={collections}
        onClose={() => setActiveVideoId(null)}
        onUpdateVideo={handleUpdateVideo}
        onDeleteVideo={handleDeleteVideo}
        onPrepareAsGift={(vid) => {
          setPendingGiftVideoId(vid.id);
          setActiveWorkspace('gifts');
        }}
      />
    </div>
  );
}
