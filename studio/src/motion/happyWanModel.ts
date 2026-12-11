const HAPPYWAN_PATTERN = /happy[\s._/-]*wan/i;

/** Whether a model id, catalogue id or label is HappyWan (HappyWan Lite included). Kept light for any importer. */
export function isHappyWanModel(...values: Array<string | undefined | null>) {
  return values.some(value => Boolean(value && HAPPYWAN_PATTERN.test(value)));
}
