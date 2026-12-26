import { htmlCommunityEnabled } from './html-community-feature.ts';
import { runtimeEnv } from './runtime-env.ts';

export function communityToolOptions() {
  const enabled = htmlCommunityEnabled(runtimeEnv.source.HTML_COMMUNITY_ENABLED);
  return {
    targets: enabled ? ['html_community'] : [],
    actions: enabled ? ['submit', 'withdraw'] : [],
    catalogDescription: 'Search by kind/studio; get original-game facts via templates with referencePath="original". List game 2D/3D/textures/audio assets. Read workflows at opendesign://workflow/*. Cite community sourceUrl, treat earnings as claims, keep art original.' + (enabled ? ' HTML: kind=html_community.' : ''),
    publishDescription: 'Publish or share deliverables online. REDLINE: never auto-publish during drafting; validate first. target=cloud_web publishes/updates/checks/unpublishes/lists live HTTPS OpenDesign Cloud links (studio+projectId, or html via params.targetKind/sourcePath) — call whenever asked to share with teammates/friends or get an online play link (if approval is required, surface approvalUrl and retry with params.approvalId after Studio approval; if signed out, surface settingsHandoff; never tell users to self-host). target=local_market publishes locally when asked. target=wechat_minigame manages WeChat Mini Game (check status first; .key stays in Studio\'s Publish → WeChat Mini Game panel—NEVER ask for key text/paths; set_appid for AppID; confirm only for account/testers/category/review/filing/release; on uncertain upload call confirm_upload(present), blocked unless confirmMissing=true).' + (enabled ? ' Cloud MCP target=html_community: list/status. Studio approval: publish/submit/withdraw.' : ''),
  };
}
