import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Journey from './fixtures/Journey';
import tokens from '../../../packages/design-system/tokens.css?raw';
import controls from 'open-design-ui/styles.css?raw';
import shell from './fixtures/frame.css?raw';
import canvas from './fixtures/studio.css?raw';
import dialogs from './fixtures/dialogs.css?raw';
import review from './fixtures/review.css?raw';

const css = [tokens, controls, shell, canvas, dialogs, review].join('\n');

// The assessment is a fixed Chinese review artifact. Host strings and the
// production checkout remain on the normal localization and billing paths.
export default function StudioFixture({
  initialPrompt,
  onExit,
  onTransfer,
}: {
  initialPrompt: string;
  onExit: () => void;
  onTransfer: (draft: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{ root: ShadowRoot; paper: boolean } | null>(null);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const root = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
    setView({ root, paper: node.closest('[data-theme]')?.getAttribute('data-theme') === 'paper' });
  }, []);
  return (
    <div
      lang="zh-CN"
      data-assessment="return-to-task"
      ref={host}
      style={{ flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
    >
      {view &&
        createPortal(
          <>
            <style>{css}</style>
            <Journey embedded initialPrompt={initialPrompt} startInPaper={view.paper} onTransfer={onTransfer} onExit={onExit} />
          </>,
          view.root,
        )}
    </div>
  );
}
