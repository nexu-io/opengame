import { Avatar } from 'open-design-ui-studio/avatar';
import { RiPlugLine } from 'open-design-ui-studio/icons';
import type { mcpClients } from './mcpClients';
import { ProviderAvatar } from './ModelArtwork';

export function McpClientAvatar({ client, inDock = false, size = 32, onLightTile = false }: { client: typeof mcpClients[number]; inDock?: boolean; size?: number | 'fill'; onLightTile?: boolean }) {
  const brand = inDock && client.id === 'codex' ? 'codex-mark' : client.brand;
  if (client.id !== 'mcp') {
    return <ProviderAvatar onLightTile={onLightTile} size={inDock ? 16 : size} name={client.name} provider={{ id: brand, custom: false }} />;
  }
  if (!inDock && size !== 'fill') {
    return <Avatar aria-hidden="true" shape="square" size={size} className={onLightTile ? 'bg-(--od-neutral-n0) text-(--od-neutral-n11)' : undefined} icon={<RiPlugLine size={24} />} />;
  }
  return <span className="om-mcp-generic-icon inline-grid size-full place-items-center" aria-hidden="true">
    <RiPlugLine size={inDock ? 16 : '100%'} />
  </span>;
}
