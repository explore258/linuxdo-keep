import { create } from 'zustand';
import type { AiStatus, BookmarkSortBy, ReadStatus, SortOrder } from '@/types';

interface UiState {
  selectedFolderId: string; // 'all' | folderId
  selectedTag: string | null;
  readFilter: 'all' | ReadStatus;
  aiFilter: 'all' | AiStatus;
  starredOnly: boolean;
  sortBy: BookmarkSortBy;
  sortOrder: SortOrder;
  searchQuery: string;
  fullTextSearch: boolean;
  activeSnapshotBookmarkId: string | null;
  commandOpen: boolean;

  setSelectedFolderId: (folderId: string) => void;
  setSelectedTag: (tag: string | null) => void;
  setReadFilter: (filter: 'all' | ReadStatus) => void;
  setAiFilter: (filter: 'all' | AiStatus) => void;
  setStarredOnly: (starredOnly: boolean) => void;
  setSortBy: (sortBy: BookmarkSortBy) => void;
  setSortOrder: (sortOrder: SortOrder) => void;
  toggleSortOrder: () => void;
  setSearchQuery: (q: string) => void;
  setFullTextSearch: (enabled: boolean) => void;
  setActiveSnapshotBookmarkId: (id: string | null) => void;
  setCommandOpen: (open: boolean) => void;
  resetFilters: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  selectedFolderId: 'all',
  selectedTag: null,
  readFilter: 'all',
  aiFilter: 'all',
  starredOnly: false,
  sortBy: 'createdAt',
  sortOrder: 'desc',
  searchQuery: '',
  fullTextSearch: false,
  activeSnapshotBookmarkId: null,
  commandOpen: false,

  setSelectedFolderId: (selectedFolderId) => set({ selectedFolderId }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setReadFilter: (readFilter) => set({ readFilter }),
  setAiFilter: (aiFilter) => set({ aiFilter }),
  setStarredOnly: (starredOnly) => set({ starredOnly }),
  setSortBy: (sortBy) => set({ sortBy }),
  setSortOrder: (sortOrder) => set({ sortOrder }),
  toggleSortOrder: () =>
    set((state) => ({ sortOrder: state.sortOrder === 'desc' ? 'asc' : 'desc' })),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setFullTextSearch: (fullTextSearch) => set({ fullTextSearch }),
  setActiveSnapshotBookmarkId: (activeSnapshotBookmarkId) => set({ activeSnapshotBookmarkId }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  resetFilters: () =>
    set({
      selectedFolderId: 'all',
      selectedTag: null,
      readFilter: 'all',
      aiFilter: 'all',
      starredOnly: false,
      searchQuery: '',
    }),
}));
