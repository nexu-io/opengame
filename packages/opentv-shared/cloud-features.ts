// Opt in only from the cloud entry point. Unknown capabilities stay disabled.
export const cloudFeatures = Object.freeze({
  AdaptStudio: true,
  Sculta3D: false,
  CanvasDirector: false,
  InteractiveStudio: true,
  RemoteMcp: true,
  SingleMainShell: true,
  YtDlpScrape: false,
  LocalH3: false,
  LocalFileSystem: false,
  LocalMcp: false,
  DesktopUpdates: false,
  LocalAgents: false,
});
