import { SettingsCenter } from '@/ui/components/SettingsCenter';

export function OptionsApp() {
  return (
    <SettingsCenter mode="page" initialTab={location.hash === '#import' ? 'import' : 'review'} />
  );
}
