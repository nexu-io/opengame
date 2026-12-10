declare module 'virtual:openmotion-i18n/meta' {
  export const knownMessageDeltas: readonly number[];
  export const legacyZhReverse: Readonly<Record<string, string>>;
}

declare module 'virtual:openmotion-i18n/locale/*' {
  import type { Message } from './manifest';
  const dictionary: Readonly<Record<string, Message>>;
  export default dictionary;
}

declare module 'virtual:openmotion-i18n/all-locales' {
  import type { Message, NonEnglishLocale } from './manifest';
  const dictionaries: Readonly<Record<NonEnglishLocale, Readonly<Record<string, Message>>>>;
  export default dictionaries;
}
