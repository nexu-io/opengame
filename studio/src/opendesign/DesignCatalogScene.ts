import { createContext } from 'react';
import type { DesignSceneTarget } from '../motion/workspacePageRouting';

export type DesignCatalogScene = DesignSceneTarget | 'systems';
export const DesignCatalogSceneContext = createContext<DesignCatalogScene | null>(null);
