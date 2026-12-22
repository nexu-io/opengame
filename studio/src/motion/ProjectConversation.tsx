import { IconButton } from 'open-design-ui/icon-button';
import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { sessionInstruction } from '../../../shared/conversation';
import type { SessionDetail, SessionArtifact } from '../../../shared/session';
import type { GalleryTemplate } from '../../../shared/catalog';
import { useI18n } from '../i18n/I18n';
import { MotionIcon } from './icons';
import { motionApi } from './useWorkspace';
import { sessionHref } from './workspaceRouting';
import { useWorkspaceChrome } from './WorkspaceFrame';
import { ModePicker } from './ModePicker';
import { markGuestHomeDraft } from './studioDraftSession';
import { guestHomeDraft } from './legacyComposerDrafts';
import { safeLocalStorage } from '../utils/safeStorage';
import { scopedDraftKey, HOME_DRAFT_STORAGE_KEY } from './authRecoveryStore';
import { canReadComposerDraft, subscribePrivateSwrIdentity, getPrivateStorageEpoch, isCurrentPrivateStorageEpoch, subscribePrivateStorageInvalidation } from './swrCache';

function useDraft(base: string) {
  const epoch = useSyncExternalStore(subscribePrivateStorageInvalidation, getPrivateStorageEpoch, () => 0);
  const key = scopedDraftKey(base);
  const [snapshot, setSnapshot] = useState<{ key: string; epoch: number; value: string }>();
  const draft = useSyncExternalStore(subscribePrivateSwrIdentity, () => {
    if (!canReadComposerDraft() || !isCurrentPrivateStorageEpoch(epoch)) return '';
    if (snapshot?.key === key && snapshot.epoch === epoch) return snapshot.value;
    try {
      const storage = safeLocalStorage();
      if (!storage) return '';
      return (key === HOME_DRAFT_STORAGE_KEY ? guestHomeDraft(storage) : storage.getItem(key)) || '';
    } catch { return ''; }
  }, () => '');
  function update(value: string) {
    if (!canReadComposerDraft() || !isCurrentPrivateStorageEpoch(epoch)) return;
    setSnapshot({ key, epoch, value });
    try {
      const storage = safeLocalStorage();
      if (!storage) return;
      if (value) storage.setItem(key, value);
      else storage.removeItem(key);
      if (key === HOME_DRAFT_STORAGE_KEY) markGuestHomeDraft(storage);
    } catch { /* Keep the current edit in memory when storage is full. */ }
  }
  return [draft, update, epoch] as const;
}
function submitShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
}

export function HomeComposer({ template, onClear }: { template?: GalleryTemplate; onClear: () => void }) {
  const { t } = useI18n();
  const { workspace, switchingDisabled, openConnections } = useWorkspaceChrome();
  const [draft, setDraft, epoch] = useDraft(HOME_DRAFT_STORAGE_KEY);
  return <div className="motion-home-composer"><form className="motion-composer" onSubmit={event => { event.preventDefault(); if (isCurrentPrivateStorageEpoch(epoch) && (draft.trim() || template) && !switchingDisabled) void workspace.startSession(draft.trim() || undefined, template?.id); }}>
    {template && <div className="motion-selected-template"><MotionIcon name="film" /><span>{template.title}</span><IconButton variant="ghost" type="button" className="motion-icon-button" aria-label={t('Remove template')} title={t('Remove template')} onClick={onClear} icon={<MotionIcon name="close" size={13} />} /></div>}
    <textarea id="home-creative-request" maxLength={8000} aria-label={t('Creative request')} placeholder={t('Describe your video…')} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={submitShortcut} disabled={workspace.busy} />
    <div className="motion-composer-tools"><ModePicker /><Button variant="plain" type="button" className="motion-button motion-button-quiet" onClick={() => document.getElementById('home-template-title')?.scrollIntoView({ behavior: 'smooth' })}><MotionIcon name="grid" />{t('Templates')}</Button><Button variant="plain" type="button" className="motion-button motion-button-quiet" onClick={() => openConnections('home_composer')}><MotionIcon name="plug" />{t('Connect Agent')}</Button><Button variant="plain" className="motion-button motion-button-primary motion-composer-submit" disabled={switchingDisabled || (!draft.trim() && !template)}><MotionIcon name="arrow-up" /><span>{t('Start conversation')}</span></Button></div>
  </form></div>;
}

export function ProjectConversation({ sessionId, onOpenArtifact }: { sessionId: string; onOpenArtifact: (artifact: SessionArtifact) => void }) {
  const { t, formatDate } = useI18n();
  const { workspace, openConnections, switchingDisabled } = useWorkspaceChrome();
  const [conversation, setConversation] = useState<SessionDetail | null>(null);
  const [draft, setDraft, epoch] = useDraft(`motion.conversation.draft.v1:${sessionId}`);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [manualCopy, setManualCopy] = useState('');
  const sending = useRef(false);
  const pending = useRef<{ id: string; content: string } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const artifacts = workspace.session?.artifacts ?? conversation?.artifacts ?? [];
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setError('');
    async function refresh() {
      try {
        const data = await motionApi<SessionDetail>(`/sessions/${sessionId}`, { signal: controller.signal });
        if (!controller.signal.aborted) setConversation(previous => !previous || previous.messages.length <= data.messages.length ? data : previous);
      } catch (err) { if (!controller.signal.aborted) setError((err as Error).message); }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 1800);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, attempt]);
  useEffect(() => { scroll.current?.scrollTo?.({ top: scroll.current.scrollHeight }); }, [conversation?.messages.length]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!isCurrentPrivateStorageEpoch(epoch) || sending.current || switchingDisabled || !conversation || !draft.trim()) return;
    sending.current = true; setBusy(true); setError(''); setFeedback('');
    const content = draft.trim();
    if (pending.current?.content !== content) pending.current = { id: crypto.randomUUID(), content };
    try {
      const data = await motionApi<SessionDetail>(`/sessions/${sessionId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending.current) });
      setConversation(data); setDraft(''); pending.current = null;
    } catch (err) { setError((err as Error).message); }
    finally { sending.current = false; setBusy(false); }
  }
  async function copy(content: string) {
    const projectId = artifacts.find(item => item.projectId === workspace.status?.projectId)?.projectId ?? artifacts[0]?.projectId;
    const instruction = sessionInstruction(new URL(sessionHref(sessionId, projectId), location.origin).href, sessionId, content);
    setManualCopy(''); setFeedback('');
    try { await navigator.clipboard.writeText(instruction); setFeedback(t('Copied for Agent')); }
    catch { setManualCopy(instruction); }
  }
  return <>
    <div className="motion-conversation-scroll" ref={scroll}>
      {conversation?.messages.map(message => <article className="motion-conversation-message" data-role={message.role} key={message.id}>
        <div className="motion-conversation-message-meta"><span>{message.role === 'assistant' ? 'Agent' : t('You')}</span><time>{formatDate(message.createdAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></div>
        <p>{message.content}</p>{message.role === 'user' && <Button variant="plain" className="motion-button motion-button-quiet" onClick={() => void copy(message.content)}><MotionIcon name="copy" size={13} />{t('Copy for Agent')}</Button>}
      </article>)}
      {conversation && artifacts.map(artifact => <Button variant="plain" className="motion-conversation-project" key={artifact.id} disabled={switchingDisabled} onClick={() => onOpenArtifact(artifact)}><MotionIcon name="film" /><span><strong>{artifact.title}</strong><small>Motion</small></span><MotionIcon name="arrow-up-right" size={14} /></Button>)}
      {conversation && !artifacts.length && <Button variant="plain" className="motion-button" disabled={switchingDisabled} onClick={() => void workspace.createArtifact(sessionId)}><MotionIcon name="plus" />{t('Create artifact')}</Button>}
      {!conversation && !error && <p className="motion-conversation-status" role="status">{t('Loading conversation…')}</p>}
      {error && <div className="motion-conversation-status" role="alert">{t(error)}{!conversation && <Button variant="plain" className="motion-button" onClick={() => retry(value => value + 1)}>{t('Retry')}</Button>}</div>}
      {feedback && <p className="motion-conversation-status" role="status">{feedback}</p>}
      {manualCopy && <textarea className="motion-manual-copy" aria-label={t('Agent instruction')} readOnly value={manualCopy} onFocus={event => event.target.select()} />}
    </div>
    <form className="motion-composer motion-conversation-composer" onSubmit={event => void save(event)}>
      <textarea maxLength={8000} aria-label={t('Creative request')} placeholder={t('Describe a change…')} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={submitShortcut} disabled={busy} />
      <div className="motion-composer-tools"><ModePicker /><Button variant="plain" type="button" className="motion-button motion-button-quiet" onClick={() => openConnections('project_composer')}><MotionIcon name="plug" />Agent</Button><IconButton variant="plain" className="motion-icon-button motion-composer-submit" aria-label={t('Save request')} title={t('Save request')} disabled={busy || switchingDisabled || !conversation || !draft.trim()} icon={<MotionIcon name="arrow-up" />} /></div>
    </form>
  </>;
}
