import { use, useState, type RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Dropdown, DropdownContent, DropdownItem, DropdownSeparator, DropdownTrigger } from 'open-design-ui/dropdown';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiAtLine from 'open-design-ui/icons/at-line';
import RiSlashCommands2 from 'open-design-ui/icons/slash-commands-2';
import RiArrowUpLine from 'open-design-ui/icons/arrow-up-line';
import RiEqualizerLine from 'open-design-ui/icons/equalizer-line';
import RiShieldCheckLine from 'open-design-ui/icons/shield-check-line';
import { parseScriptToStory } from '@shared/interactive-engine';
import { PortalContainer } from '../../productRoot';
import { useI18n } from '../../store/useI18n';
import { getInteractiveStudioCopy } from '@/i18n/interactive-studio';
import { LazyStyle } from '../common/LazyStyle';
import agentPanelCss from '../agent/agent-panel.css?inline';

type Ratio = '16:9' | '9:16';

export function ScriptComposerControls({ zh, disabled, text, title, editor, send, pick, update, onImport }: {
  zh: boolean;
  disabled: boolean;
  text: string;
  title: string;
  editor: RefObject<HTMLTextAreaElement | null>;
  send: RefObject<HTMLButtonElement | null>;
  pick: () => void;
  update: (text: string) => void;
  onImport: (text: string, title: string | undefined, ratio: Ratio) => void;
}) {
  const t = useI18n();
  const { hub } = getInteractiveStudioCopy(zh);
  const portal = use(PortalContainer);
  const [ratio, setRatio] = useState<Ratio>('16:9');
  const [confirm, setConfirm] = useState(true);
  const [preview, setPreview] = useState<ReturnType<typeof parseScriptToStory>>();
  const [targets, setTargets] = useState<string[]>([]);
  const body = text.trim();
  const name = (title || body.split('\n', 1)[0].replace(/^#+\s*/, '').trim().slice(0, 32)).slice(0, 256);
  const parse = () => parseScriptToStory({ projectId: '', title: name || hub.untitled, scriptText: body, aspectRatio: ratio });
  const mode = confirm ? t.agentStatus.step : t.agentStatus.auto;

  function insert(prefix: string, label: string, suffix = '') {
    const el = editor.current;
    if (!el) return;
    const before = text.slice(0, el.selectionStart);
    const after = text.slice(el.selectionEnd);
    const start = before + (before && !before.endsWith('\n') ? '\n' : '') + prefix;
    update(start + label + suffix + (after && !after.startsWith('\n') ? '\n' : '') + after);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start.length, start.length + label.length);
    });
  }

  function create() {
    if (disabled || !body) return;
    setPreview(undefined);
    onImport(body, name || undefined, ratio);
  }

  return (
    <div className="otv-composer-controls">
      <LazyStyle id="otv-agent-panel" css={agentPanelCss} />
      <div className="otv-composer-settings" role="group" aria-label={t.home.creationSettings}>
        <IconButton type="button" variant="ghost" size="sm" className="rounded-full" disabled={disabled}
          title={hub.importScript} aria-label={hub.importScript} icon={<RiAddLine size={20} />} onClick={pick} />
        <Dropdown modal={false} onOpenChange={open => {
          if (open) setTargets(body ? [...new Set(parse().nodes.map(node => node.title))] : []);
        }}>
          <DropdownTrigger render={<IconButton type="button" size="sm" variant="ghost" className="otv-icon-action otv-editor-toggle"
            disabled={disabled} title={hub.referenceScene} aria-label={hub.referenceScene} icon={<RiAtLine size={14} />} />} />
          <DropdownContent container={portal} placement="bottom-start">
            {targets.map(target => <DropdownItem key={target} onClick={() => insert('- ', hub.choiceName, ' → ' + target)}>
              {target}
            </DropdownItem>)}
            {!targets.length && <DropdownItem onClick={() => insert('## ', hub.sceneName)}>{hub.addScene}</DropdownItem>}
          </DropdownContent>
        </Dropdown>
        <Dropdown modal={false}>
          <DropdownTrigger render={<IconButton type="button" size="sm" variant="ghost" className="otv-icon-action otv-editor-toggle"
            disabled={disabled} title={hub.commands} aria-label={hub.commands} icon={<RiSlashCommands2 size={14} />} />} />
          <DropdownContent container={portal} placement="bottom-start">
            <DropdownItem onClick={() => insert('## ', hub.sceneName)}>{hub.addScene}</DropdownItem>
            <DropdownItem onClick={() => insert('- ', hub.choiceName, ' → ' + hub.sceneName)}>{hub.addChoice}</DropdownItem>
            <DropdownItem onClick={() => insert('## ', hub.endingName)}>{hub.addEnding}</DropdownItem>
          </DropdownContent>
        </Dropdown>
      </div>
      <div className="otv-composer-right">
        <Dropdown modal={false}>
          <DropdownTrigger render={<Button variant="plain" type="button" className="otv-composer-settings-btn"
            data-has-badge={ratio !== '16:9' || undefined} disabled={disabled} title={hub.settings + ' · ' + ratio}
            aria-label={hub.settings}><RiEqualizerLine size={14} /></Button>} />
          <DropdownContent container={portal} placement="bottom-end">
            {(['16:9', '9:16'] as const).map(value => (
              <DropdownItem key={value} onClick={() => setRatio(value)}>{hub.ratio} {value}{ratio === value && ' ✓'}</DropdownItem>
            ))}
            <DropdownSeparator />
            <DropdownItem onClick={() => setConfirm(true)}>{t.agentStatus.step}{confirm && ' ✓'}</DropdownItem>
            <DropdownItem onClick={() => setConfirm(false)}>{t.agentStatus.auto}{!confirm && ' ✓'}</DropdownItem>
          </DropdownContent>
        </Dropdown>
        <Button variant="plain" type="button" className={confirm ? 'otv-mode-status-chip is-confirm' : 'otv-mode-status-chip'}
          disabled={disabled} onClick={() => setConfirm(!confirm)} title={t.agentStatus.change}>
          <RiShieldCheckLine size={11} /><span>{mode}</span>
        </Button>
        <IconButton type="button" variant="primary" size="sm" className="rounded-full"
          ref={send} data-testid="interactive-import-script" title={hub.buildTree} aria-label={hub.buildTree}
          icon={<RiArrowUpLine size={17} />} disabled={disabled || !body}
          onClick={() => confirm ? setPreview(parse()) : create()} />
      </div>
      <Dialog.Root open={!!preview} onOpenChange={open => { if (!open) setPreview(undefined); }}>
        <Dialog.Portal container={portal}>
          <Dialog.Viewport className="otv-modal-backdrop">
            <Dialog.Popup className="otv-modal otv-source-modal">
              <div className="otv-modal-header">
                <Dialog.Title className="otv-modal-title">{hub.reviewTree} · {ratio}</Dialog.Title>
                <Dialog.Close render={<Button variant="plain" size="sm">{t.app.cancel}</Button>} />
              </div>
              <div className="otv-source-body">
                {preview?.nodes.map(node => (
                  <div key={node.id}>
                    <strong>{node.code} · {node.title}</strong>
                    {node.choices.map(choice => <div key={choice.id}>{choice.label} → {preview.nodes.find(n => n.id === choice.targetNodeId)?.title}</div>)}
                  </div>
                ))}
              </div>
              <Button variant="primary" disabled={disabled} onClick={create}>{hub.buildTree}</Button>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
