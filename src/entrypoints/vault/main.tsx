import '@/ui/styles/globals.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { VaultFullPageApp } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <VaultFullPageApp />
  </StrictMode>,
);
