import '@/ui/styles/globals.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { LibraryErrorBoundary } from '@/ui/components/LibraryErrorBoundary';
import { VaultFullPageApp } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LibraryErrorBoundary>
      <VaultFullPageApp />
    </LibraryErrorBoundary>
  </StrictMode>,
);
