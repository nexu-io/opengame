// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { McpClientAvatar } from './McpClientAvatar';
import { mcpClients } from './mcpClients';

it.each(mcpClients)('keeps $name at the sidebar size unless the caller requests a different size', client => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<div>
    <McpClientAvatar client={client} />
    <McpClientAvatar client={client} size={40} />
    <McpClientAvatar client={client} size="fill" />
  </div>);
  const [sidebar, card, hero] = host.querySelectorAll<HTMLElement>('div > span');
  expect([sidebar.style.width, sidebar.style.height]).toEqual(['32px', '32px']);
  expect([card.style.width, card.style.height]).toEqual(['40px', '40px']);
  expect(hero.classList.contains('size-full')).toBe(true);
});
