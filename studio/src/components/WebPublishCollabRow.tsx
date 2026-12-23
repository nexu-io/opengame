import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';
import type { CloudAccountSummary } from '../motion/cloudAccountTypes';
import { openTeamInvitePage, shouldShowSoloTeamInvitePrompt } from '../motion/teamInvite';
import type { V2ClientEventContext } from '../motion/trackingV2';
import { useCloudDisklessMode } from '../utils/cloudRuntime';
import './webPublishCollabRow.css';
import { RiUserAddLine } from 'open-design-ui/icons';

export function WebPublishCollabRow({
  account,
  workId,
  studio,
  workType,
}: {
  account: CloudAccountSummary | null | undefined;
  workId: string | undefined;
  studio: V2ClientEventContext['studio'];
  workType: V2ClientEventContext['workType'];
}) {
  const { t } = useI18n();
  const cloudMode = useCloudDisklessMode();
  if (!cloudMode || !shouldShowSoloTeamInvitePrompt(account)) return null;
  return (
    <div className="om-web-publish-collab-row" data-testid="web-publish-invite-row">
      <span className="om-web-publish-collab-copy">
        {t('Need to edit together?')}
      </span>
      <Button
        variant="plain"
        type="button"
        className="om-web-publish-collab-btn"
        onClick={() => {
          openTeamInvitePage(account, {
            page: 'studio',
            area: 'publish_popover',
            optionValue: 'invite_teammates_publish',
            workId,
            ctx: { studio, workType },
          });
        }}
      >
        <RiUserAddLine size={13} />
        <span>{t('Invite teammates', undefined, 'publish popover')}</span>
      </Button>
    </div>
  );
}
