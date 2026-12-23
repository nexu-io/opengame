import { Popover } from '@base-ui/react/popover';
import { Button } from 'open-design-ui/button';
import { useEffect, useState } from 'react';
import { Menu, MenuItem } from '../components/ui/Menu';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useAccountSummary } from './AccountSettings';
import './studioProjects.css';
import { RiArrowDownSLine, RiCheckLine, RiGroupLine, RiLockLine } from 'open-design-ui/icons';

export type ProjectPresenceKind = 'design' | 'motion' | 'game';

export interface ActiveProjectViewer {
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  role?: 'owner' | 'admin' | 'editor' | 'member' | 'viewer';
  filePath?: string;
}

const HEARTBEAT_INTERVAL_MS = 10_000;
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

function viewerInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  if (CJK_RE.test(trimmed)) {
    return Array.from(trimmed)[0] ?? '?';
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${Array.from(parts[0]!)[0] ?? ''}${Array.from(parts[1]!)[0] ?? ''}`.toUpperCase();
  }
  return Array.from(trimmed).slice(0, 2).join('').toUpperCase() || '?';
}

function viewerTone(viewer: ActiveProjectViewer): 'owner' | 'admin' | 'editor' | 'member' {
  if (viewer.role === 'owner') return 'owner';
  if (viewer.role === 'admin') return 'admin';
  if (viewer.role === 'editor') return 'editor';
  return 'member';
}

function viewerRoleLabel(
  role: ActiveProjectViewer['role'],
  isZh: boolean,
): string {
  switch (role) {
    case 'owner':
      return isZh ? '所有者' : 'Owner';
    case 'admin':
      return isZh ? '管理员' : 'Admin';
    case 'viewer':
      return isZh ? '查看者' : 'Viewer';
    case 'editor':
      return isZh ? '编辑者' : 'Editor';
    default:
      return isZh ? '成员' : 'Member';
  }
}

function PresenceAvatar({
  viewer,
  isSelf,
  size = 'sm',
}: {
  viewer: ActiveProjectViewer;
  isSelf: boolean;
  size?: 'sm' | 'md';
}) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [viewer.avatarUrl]);
  const showImg = Boolean(viewer.avatarUrl && !imgFailed);
  const cls = size === 'md' ? 'om-presence-row-avatar' : 'om-presence-avatar';
  return (
    <span
      className={cls}
      data-role={viewerTone(viewer)}
      data-self={isSelf ? 'true' : undefined}
      title={viewer.displayName}
      aria-hidden={size === 'md' ? 'true' : undefined}
    >
      {showImg ? (
        <img
          src={viewer.avatarUrl!}
          alt=""
          className="om-presence-avatar-img"
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        viewerInitials(viewer.displayName)
      )}
      {size === 'md' && <span className="om-presence-online-dot" aria-hidden="true" />}
    </span>
  );
}

/**
 * Multi-viewer online presence stack (aligned with OpenDesign Cloud PresenceBar).
 * Hidden when the viewer is alone or the project is private.
 */
export function ProjectPresenceBar({
  kind,
  projectId,
  visibility,
  filePath,
  max = 4,
  enabled = true,
}: {
  kind: ProjectPresenceKind;
  projectId: string;
  visibility?: 'private' | 'team';
  filePath?: string;
  max?: number;
  enabled?: boolean;
}) {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith('zh');
  const { account } = useAccountSummary({ eager: false, enabled: false });
  const isTeamWorkspace = account?.activeWorkspace?.workspaceType === 'team';
  const selfDisplayName = account?.user?.name?.trim() || account?.user?.email?.split('@')[0] || '';
  const selfAvatarUrl = account?.user?.avatarUrl ?? null;

  const [selfUserId, setSelfUserId] = useState<string | null>(null);
  const [viewers, setViewers] = useState<ActiveProjectViewer[]>([]);
  const [open, setOpen] = useState(false);
  const active = Boolean(enabled && projectId && isTeamWorkspace && visibility === 'team');

  useEffect(() => {
    if (!active) {
      setViewers([]);
      setOpen(false);
      return;
    }
    let cancelled = false;
    let inflight = false;

    const beat = async () => {
      if (cancelled || inflight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inflight = true;
      try {
        const res = await fetch('/motion-api/presence/heartbeat', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind,
            projectId,
            ...(filePath ? { filePath } : {}),
          }),
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { selfUserId?: unknown; viewers?: unknown };
        if (!cancelled && typeof data?.selfUserId === 'string' && data.selfUserId) {
          setSelfUserId(data.selfUserId);
        }
        if (!cancelled && Array.isArray(data?.viewers)) {
          const valid = data.viewers.filter(
            (item): item is ActiveProjectViewer =>
              Boolean(item && typeof item === 'object' && typeof (item as ActiveProjectViewer).userId === 'string'),
          );
          setViewers(valid);
        }
      } catch {
        // Presence is best-effort; keep last known roster on transient network hiccup.
      } finally {
        inflight = false;
      }
    };

    void beat();
    const timer = window.setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void beat();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, kind, projectId, filePath]);

  if (!active) return null;

  const normalized = viewers
    .map((viewer) => {
      const isSelf = Boolean(selfUserId && viewer.userId === selfUserId);
      const name = viewer.displayName?.trim() || (isSelf ? selfDisplayName : '');
      return {
        ...viewer,
        displayName: name,
        avatarUrl: viewer.avatarUrl || (isSelf ? selfAvatarUrl : null),
      };
    })
    .filter((viewer) => Boolean(viewer.displayName));

  const selfEntry = selfUserId ? normalized.find((v) => v.userId === selfUserId) ?? null : null;
  const others = selfEntry ? normalized.filter((v) => v.userId !== selfEntry.userId) : normalized;
  const ordered = selfEntry ? [selfEntry, ...others] : others;

  // Presence answers "who ELSE is viewing" — stay hidden when alone.
  const selfIsAlone = ordered.length === 1 && Boolean(selfEntry && ordered[0]?.userId === selfEntry.userId);
  if (ordered.length === 0 || selfIsAlone) return null;

  const shown = ordered.slice(0, max);
  const overflow = ordered.length - shown.length;
  const total = ordered.length;
  const ariaLabel = isZh ? `${total} 人正在查看此项目` : `${total} people viewing this project`;

  return (
    <div className="om-presence-container" role="group" aria-label={ariaLabel}>
      <Popover.Root modal={false} open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={
            <Button
              type="button"
              variant="plain"
              className="om-presence-trigger"
              aria-label={ariaLabel}
              data-testid="project-presence-trigger"
            >
              {shown.map((viewer) => (
                <PresenceAvatar
                  key={viewer.userId}
                  viewer={viewer}
                  isSelf={Boolean(selfUserId && viewer.userId === selfUserId)}
                />
              ))}
              {overflow > 0 && (
                <span
                  className="om-presence-overflow"
                  title={isZh ? `还有 ${overflow} 人在线` : `${overflow} more online`}
                >
                  +{overflow}
                </span>
              )}
            </Button>
          }
        />
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-150">
            <Popover.Popup
              initialFocus={false}
              className="om-presence-popover"
              aria-label={isZh ? '正在查看' : 'Currently viewing'}
              data-testid="project-presence-popover"
            >
              <div className="om-presence-popover-header">
                <strong>{isZh ? '正在查看' : 'Viewing now'}</strong>
                <span>{isZh ? `${total} 人在线` : `${total} online`}</span>
              </div>
              <ul className="om-presence-list">
                {ordered.map((viewer) => {
                  const isSelf = Boolean(selfUserId && viewer.userId === selfUserId);
                  const activity = viewer.filePath
                    ? isZh
                      ? `正在查看 ${viewer.filePath}`
                      : `Viewing ${viewer.filePath}`
                    : isZh
                      ? isSelf
                        ? '你正在查看此项目'
                        : '正在查看此项目'
                      : isSelf
                        ? 'You are viewing this project'
                        : 'Viewing this project';
                  return (
                    <li key={viewer.userId} className="om-presence-row">
                      <PresenceAvatar viewer={viewer} isSelf={isSelf} size="md" />
                      <div className="om-presence-row-text">
                        <span className="om-presence-row-name">
                          <span className="om-presence-row-title">{viewer.displayName}</span>
                          {isSelf && <span className="om-presence-self-tag">{isZh ? '我' : 'You'}</span>}
                          <span className="om-presence-role-tag">{viewerRoleLabel(viewer.role, isZh)}</span>
                        </span>
                        <span className="om-presence-row-activity">{activity}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

/**
 * Compact header team/private visibility toggle button.
 * Shown only inside team workspaces; owners get a 2-option dropdown, non-owners see a read-only pill.
 */
export function ProjectVisibilityControl({
  visibility,
  isOwner = true,
  busy = false,
  onChangeVisibility,
}: {
  visibility?: 'private' | 'team';
  isOwner?: boolean;
  busy?: boolean;
  onChangeVisibility?: (next: 'private' | 'team') => void | Promise<void>;
}) {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith('zh');
  const { account } = useAccountSummary({ eager: false, enabled: false });
  const isTeamWorkspace = account?.activeWorkspace?.workspaceType === 'team';

  if (!isTeamWorkspace) return null;

  const isTeam = visibility === 'team';
  const label = isTeam
    ? isZh ? '团队' : 'Team'
    : isZh ? '仅自己可见' : 'Private';
  const iconName = isTeam ? 'group-line' : 'lock-line';

  if (!isOwner || !onChangeVisibility) {
    return (
      <Tooltip
        label={
          isZh
            ? isTeam
              ? '团队成员均可查看 · 仅创建者可更改可见范围'
              : '仅项目创建者可见'
            : isTeam
              ? 'Visible to team · Only the owner can change visibility'
              : 'Private to owner'
        }
      >
        <span
          className="om-header-visibility-pill"
          data-visibility={isTeam ? 'team' : 'private'}
          data-readonly="true"
          data-testid="project-visibility-control"
        >
          <RemixIcon name={iconName} size={13} />
          <span>{label}</span>
        </span>
      </Tooltip>
    );
  }

  return (
    <Menu
      align="end"
      trigger={
        <Button
          type="button"
          variant="plain"
          className="om-header-visibility-pill"
          data-visibility={isTeam ? 'team' : 'private'}
          disabled={busy}
          aria-label={isZh ? `可见范围：${label}` : `Visibility: ${label}`}
          data-testid="project-visibility-control"
        >
          <RemixIcon name={iconName} size={13} />
          <span>{label}</span>
          <RiArrowDownSLine size={13} className="om-header-visibility-caret" />
        </Button>
      }
    >
      <MenuItem
        disabled={busy}
        onClick={() => {
          if (!isTeam) void onChangeVisibility('team');
        }}
      >
        <RiGroupLine size={14} />
        <span className="om-visibility-menu-copy">
          <span className="om-visibility-menu-title">{isZh ? '团队可见' : 'Team'}</span>
          <span className="om-visibility-menu-desc">
            {isZh ? '团队空间成员均可查看' : 'Everyone in this team workspace can view'}
          </span>
        </span>
        {isTeam && <RiCheckLine size={14} className="om-visibility-menu-check" />}
      </MenuItem>
      <MenuItem
        disabled={busy}
        onClick={() => {
          if (isTeam) void onChangeVisibility('private');
        }}
      >
        <RiLockLine size={14} />
        <span className="om-visibility-menu-copy">
          <span className="om-visibility-menu-title">{isZh ? '仅自己可见' : 'Private'}</span>
          <span className="om-visibility-menu-desc">
            {isZh ? '仅项目创建者本人可见' : 'Only visible to the project owner'}
          </span>
        </span>
        {!isTeam && <RiCheckLine size={14} className="om-visibility-menu-check" />}
      </MenuItem>
    </Menu>
  );
}
