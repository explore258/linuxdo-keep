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

function readHashTarget(): { tab: SettingsTabKey; section?: 'conflicts' } {
  const raw = location.hash.replace(/^#/, '').trim();
  const parts = raw.split('&').filter(Boolean);
  let tab: SettingsTabKey = 'general';
  let section: 'conflicts' | undefined;

  for (const part of parts) {
    if (part.startsWith('settings=')) {
      const param = part.slice('settings='.length) as SettingsTabKey;
      if (VALID_TABS.has(param)) tab = param;
    } else if (part.startsWith('section=')) {
      const param = part.slice('section='.length);
      if (param === 'conflicts') section = 'conflicts';
    } else if (VALID_TABS.has(part as SettingsTabKey)) {
      tab = part as SettingsTabKey;
    }
  }
  return { tab, section };
}

export function OptionsApp() {
  const [target, setTarget] = useState(() => readHashTarget());
  const [sectionNonce, setSectionNonce] = useState(0);

  useEffect(() => {
    const onHashChange = () => {
      const next = readHashTarget();
      setTarget(next);
      if (next.section) setSectionNonce((n) => n + 1);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return (
    <SettingsCenter
      mode="page"
      initialTab={target.tab}
      initialSection={target.section}
      sectionRequestNonce={sectionNonce}
      onReplayOnboarding={() => void sendMessage('openFullPage', { onboarding: true })}
    />
  );
}
