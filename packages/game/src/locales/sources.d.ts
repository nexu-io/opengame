declare module 'virtual:game-locale/catalog' {
  type Manifest = typeof import('../../../../studio/src/i18n/manifest.ts');
  type Language = import('../../../../studio/src/i18n/manifest.ts').NonEnglishLocale;
  type Message = import('../../../../studio/src/i18n/manifest.ts').Message;
  export const metadata: Pick<Manifest, 'languages' | 'I18N_NAMESPACES' | 'NON_ENGLISH_LOCALES'> & {
    known: string[];
    reverse: Record<string, string>;
    singular: Record<string, string>;
  };
  export const loaders: Record<Language, () => Promise<{ default: Record<string, Message> }>>;
}
