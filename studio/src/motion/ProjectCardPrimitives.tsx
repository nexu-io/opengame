import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useState } from 'react';
import { Menu, MenuItem, MenuSeparator } from '../components/ui/Menu';
import { useI18n } from '../i18n/I18n';
import { SettingsDialog } from './settingsPrimitives';
import './studioProjects.css';
import { RiDeleteBinLine, RiEditLine, RiGroupLine, RiLockLine, RiMoreLine } from 'open-design-ui/icons';

export type ProjectOwnerFallback = {
  name?: string | null;
  avatarUrl?: string | null;
};

export type ProjectCardMenuCallbacks = {
  onToggleVisibility?: (nextVisibility: 'private' | 'team') => void;
  onRename?: () => void;
  onDelete?: () => void;
  deleteKind?: 'trash' | 'delete';
  busy?: boolean;
};

export function resolveProjectOwner(
  project: { ownerName?: string | null; ownerAvatarUrl?: string | null; isOwner?: boolean },
  currentUser?: ProjectOwnerFallback | null,
): { name: string | null; avatarUrl: string | null } {
  const explicitName = typeof project.ownerName === 'string' && project.ownerName.trim() ? project.ownerName.trim() : null;
  const explicitAvatar =
    typeof project.ownerAvatarUrl === 'string' && project.ownerAvatarUrl.trim() ? project.ownerAvatarUrl.trim() : null;
  if (explicitName) {
    return {
      name: explicitName,
      avatarUrl: explicitAvatar ?? (project.isOwner !== false ? currentUser?.avatarUrl?.trim() || null : null),
    };
  }
  if (project.isOwner !== false && currentUser?.name?.trim()) {
    return {
      name: currentUser.name.trim(),
      avatarUrl: explicitAvatar ?? (currentUser.avatarUrl?.trim() || null),
    };
  }
  return { name: null, avatarUrl: explicitAvatar };
}

function ownerInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const [first] = Array.from(trimmed);
  return (first ?? '?').toUpperCase();
}

export function ProjectOwnerAvatar({
  name,
  avatarUrl,
}: {
  name: string;
  avatarUrl?: string | null;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);
  const showImage = Boolean(avatarUrl && !imgFailed);
  return (
    <span className="om-project-owner-avatar" aria-hidden="true">
      {showImage ? (
        <img
          src={avatarUrl!}
          alt=""
          className="om-project-owner-avatar-img"
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        ownerInitial(name)
      )}
    </span>
  );
}

export function ProjectCreatorMeta({
  ownerName,
  ownerAvatarUrl,
  isOwner,
  currentUser,
  fallbackLabel,
  timeLabel,
}: {
  ownerName?: string | null;
  ownerAvatarUrl?: string | null;
  isOwner?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  fallbackLabel: string;
  timeLabel: string;
}) {
  const owner = resolveProjectOwner({ ownerName, ownerAvatarUrl, isOwner }, currentUser);
  if (!owner.name) {
    return (
      <span className="om-muted om-project-owner-row">
        <span className="om-project-owner-name">{fallbackLabel}</span>
        {timeLabel && <span className="om-project-owner-time">{`· ${timeLabel}`}</span>}
      </span>
    );
  }
  return (
    <span className="om-muted om-project-owner-row" title={owner.name}>
      <ProjectOwnerAvatar name={owner.name} avatarUrl={owner.avatarUrl} />
      <span className="om-project-owner-name">{owner.name}</span>
      {timeLabel && <span className="om-project-owner-time">{`· ${timeLabel}`}</span>}
    </span>
  );
}

export function ProjectCardCaption({
  title,
  ownerName,
  ownerAvatarUrl,
  isOwner,
  currentUser,
  fallbackLabel,
  timeLabel,
  typePill,
}: {
  title: string;
  ownerName?: string | null;
  ownerAvatarUrl?: string | null;
  isOwner?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  fallbackLabel: string;
  timeLabel: string;
  typePill: string;
}) {
  return (
    <span className="om-asset-tile-caption">
      <strong title={title}>{title}</strong>
      <ProjectCreatorMeta
        ownerName={ownerName}
        ownerAvatarUrl={ownerAvatarUrl}
        isOwner={isOwner}
        currentUser={currentUser}
        fallbackLabel={fallbackLabel}
        timeLabel={timeLabel}
      />
      <span className="om-asset-tile-meta">
        <span className="om-asset-type-pill">{typePill}</span>
      </span>
    </span>
  );
}

export function ProjectCoverVisibilityBadge({
  visibility,
  isTeamWorkspace,
}: {
  visibility?: 'private' | 'team';
  isTeamWorkspace: boolean;
}) {
  const { locale, t } = useI18n();
  if (!isTeamWorkspace) return null;
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const isTeam = visibility === 'team';
  const label = isTeam
    ? (isZh ? '团队' : t('Team'))
    : (isZh ? '仅自己可见' : t('Private'));
  return (
    <span className="om-project-cover-badges" aria-hidden="true">
      <span className="om-project-cover-visibility" data-visibility={isTeam ? 'team' : 'private'}>
        {isTeam ? <RiGroupLine size={11} /> : <RiLockLine size={11} />}
        {label}
      </span>
    </span>
  );
}

export function ProjectCardMoreMenu({
  visibility,
  isTeamWorkspace,
  canToggleVisibility,
  canRename,
  canDelete,
  callbacks,
  variant = 'cover',
}: {
  visibility?: 'private' | 'team';
  isTeamWorkspace: boolean;
  canToggleVisibility: boolean;
  canRename: boolean;
  canDelete: boolean;
  callbacks?: ProjectCardMenuCallbacks;
  variant?: 'cover' | 'list';
}) {
  const { locale, t } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const showToggle = Boolean(isTeamWorkspace && canToggleVisibility && callbacks?.onToggleVisibility);
  const showRename = Boolean(canRename && callbacks?.onRename);
  const showDelete = Boolean(canDelete && callbacks?.onDelete);
  if (!showToggle && !showRename && !showDelete) return null;

  const isTeam = visibility === 'team';
  const nextVisibility: 'private' | 'team' = isTeam ? 'private' : 'team';
  const visibilityLabel = isTeam
    ? (isZh ? '设为仅自己可见' : 'Make private')
    : (isZh ? '设为团队可见' : 'Share with team');
  const deleteLabel = callbacks?.deleteKind === 'trash'
    ? (isZh ? '移入回收站' : t('Move to trash'))
    : (isZh ? '删除' : t('Delete'));

  return (
    <Menu
      modal={false}
      side="bottom"
      align="end"
      aria-label={t('More actions')}
      className="om-selection-panel om-menu-panel"
      trigger={
        <IconButton
          size="sm"
          variant="plain"
          type="button"
          disabled={callbacks?.busy}
          className={variant === 'list' ? 'om-asset-list-menu-btn' : 'om-project-card-more'}
          aria-label={t('More actions')}
          icon={<RiMoreLine size={16} />}
          onClick={event => event.stopPropagation()}
        />
      }
    >
      {showToggle && (
        <MenuItem onClick={() => callbacks!.onToggleVisibility!(nextVisibility)}>
          <span className="om-menu-label">
            {nextVisibility === 'team' ? <RiGroupLine size={15} /> : <RiLockLine size={15} />}
            {visibilityLabel}
          </span>
        </MenuItem>
      )}
      {showRename && (
        <MenuItem onClick={() => callbacks!.onRename!()}>
          <span className="om-menu-label">
            <RiEditLine size={15} />
            {isZh ? '重命名' : t('Rename')}
          </span>
        </MenuItem>
      )}
      {showDelete && (
        <>
          {(showToggle || showRename) && <MenuSeparator />}
          <MenuItem tone="danger" onClick={() => callbacks!.onDelete!()}>
            <span className="om-menu-label">
              <RiDeleteBinLine size={15} />
              {deleteLabel}
            </span>
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

export function ProjectRenameDialog({
  title,
  initialValue,
  busy = false,
  error = null,
  onClose,
  onSubmit,
}: {
  title: string;
  initialValue: string;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (nextTitle: string) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const [draft, setDraft] = useState(initialValue);
  useEffect(() => {
    setDraft(initialValue);
  }, [initialValue]);
  return (
    <SettingsDialog onClose={() => { if (!busy) onClose(); }} title={title}>
      <form
        className="om-asset-action-dialog"
        onSubmit={event => {
          event.preventDefault();
          const trimmed = draft.trim();
          if (trimmed && !busy) onSubmit(trimmed);
        }}
      >
        <label className="om-field">
          <input
            autoFocus
            type="text"
            value={draft}
            maxLength={120}
            aria-label={isZh ? '项目名称' : 'Project name'}
            onChange={event => setDraft(event.currentTarget.value)}
          />
        </label>
        {error && <p className="om-asset-action-dialog-error" role="alert">{error}</p>}
        <div className="om-asset-action-dialog-foot">
          <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" type="submit" variant="primary" loading={busy} disabled={!draft.trim() || busy}>
            {t('Save')}
          </Button>
        </div>
      </form>
    </SettingsDialog>
  );
}

export function ProjectDeleteDialog({
  title,
  description,
  confirmLabel,
  busy = false,
  error = null,
  onClose,
  onConfirm,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <SettingsDialog onClose={() => { if (!busy) onClose(); }} title={title}>
      <div className="om-asset-action-dialog">
        <p className="om-muted">{description}</p>
        {error && <p className="om-asset-action-dialog-error" role="alert">{error}</p>}
        <div className="om-asset-action-dialog-foot">
          <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" type="button" variant="danger" loading={busy} disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </SettingsDialog>
  );
}
