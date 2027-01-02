import { useEffect, useState } from 'react';
import { sendMessage } from '@/core/messaging/protocol';
import { SettingsCenter, type SettingsTabKey } from '@/ui/components/SettingsCenter';

const VALID_TABS = new Set<SettingsTabKey>([
  'general',
  'reading',
  'llm',
  'rules',
  'import',
  'sync',
  'help',
  'review',
  'folders',
  'tags',
]);

function readHashTab(): SettingsTabKey {
  const raw = location.hash.replace(/^#/, '').trim();
  if (raw.startsWith('settings=')) {
    const param = raw.slice('settings='.length) as SettingsTabKey;
    if (VALID_TABS.has(param)) return param;
  }
  if (VALID_TABS.has(raw as SettingsTabKey)) {
    return raw as SettingsTabKey;
  }
  return 'general';
}

export function OptionsApp() {
  const [tab, setTab] = useState<SettingsTabKey>(() => readHashTab());

  useEffect(() => {
    const onHashChange = () => setTab(readHashTab());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return (
    <SettingsCenter
      mode="page"
      initialTab={tab}
      onReplayOnboarding={() => void sendMessage('openFullPage', { onboarding: true })}
    />
  );
}
