export interface AmrOneTapAttribution {
  readonly utmSource?: string;
  readonly utmMedium?: string;
  readonly utmCampaign?: string;
  readonly utmContent?: string;
  readonly utmTerm?: string;
  readonly landingPath?: string;
  readonly odEntry?: Record<string, unknown>;
  readonly surface?: string;
  readonly deviceId?: string;
  readonly odDeviceIdConsent?: boolean;
  readonly hookId?: string;
  readonly entryId?: string;
  readonly refShareId?: string;
  readonly refWorkId?: string;
  readonly firstTouch?: Record<string, unknown>;
  readonly lastTouch?: Record<string, unknown>;
}
