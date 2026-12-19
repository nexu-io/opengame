import { Button } from 'open-design-ui/button';
import { RemixIcon } from '../../../../packages/design-system/react/RemixIcons';
import { Select } from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import type { MigrationWorkspaceOption } from './migrationAdapter';

interface Props {
  account: string;
  workspace?: MigrationWorkspaceOption;
  picker?: {
    spaces: MigrationWorkspaceOption[];
    onSelect: (id: string) => void;
    onChangeAccount?: () => void;
  };
}

function spaceIcon(space: MigrationWorkspaceOption) {
  return <RemixIcon name={space.kind === 'team' ? 'group-line' : 'lock-line'} size={14} />;
}

export function MigrationDestination({ account, workspace, picker }: Props) {
  if (!picker && !workspace) return null;
  return (
    <div className="om-mig-card om-mig-destination">
      <span className="om-mig-muted">导入位置</span>
      <div className="om-mig-recipient">
        {picker?.onChangeAccount ? (
          <Tooltip label="更换账号">
            <Button type="button" variant="plain" className="om-mig-receiver"
              aria-label={`${account}，更换账号`} onClick={picker.onChangeAccount}>
              {account}
            </Button>
          </Tooltip>
        ) : <strong className="om-mig-receiver">{account}</strong>}
        {workspace && picker && (
          <Select label="导入位置" appearance="boxed" value={workspace.id} onCommit={picker.onSelect}
            className="om-mig-select"
            options={picker.spaces.map(space => ({
              value: space.id, label: space.name, disabled: space.kind === 'enterprise_locked',
              description: space.description, icon: spaceIcon(space),
            }))} />
        )}
        {workspace && !picker && (
          <span className="om-mig-space" title={workspace.description}>
            <span className="om-select-icon" aria-hidden="true">{spaceIcon(workspace)}</span>
            {workspace.name}
          </span>
        )}
      </div>
      {!workspace && (
        <span role="alert">没有可导入的空间，请联系管理员开通权限{picker?.onChangeAccount && '或更换账号'}。</span>
      )}
    </div>
  );
}
