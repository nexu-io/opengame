/** Tools offered to external clients of hosted OpenGame. Pilot uses its own turn-scoped contract. */
export const externalMediaTools = [
  {
    name: 'openmotion_media_use',
    description: 'Inspect media providers and discover image, video and audio models. Use reference for provider guidance and models for model IDs and input schemas.',
    actions: ['inspect', 'reference', 'models'],
    fields: ['provider', 'refresh', 'query', 'modality', 'mode', 'offset', 'limit'],
  },
  {
    name: 'openmotion_assets_use',
    description: 'Generate media in workspace Assets with a model ID and a stable requestId. Poll status using the original jobId. Use get for metadata and read for the saved version’s file URL. Download from this server using the same bearer token.',
    actions: ['generate', 'jobs', 'status', 'get', 'read', 'cancel', 'retry_save', 'resume'],
    fields: ['requestId', 'assetId', 'versionId', 'parentVersionId', 'jobId', 'model', 'modality',
      'mode', 'audioKind', 'prompt', 'name', 'parameters', 'references', 'offset', 'limit'],
  },
];
