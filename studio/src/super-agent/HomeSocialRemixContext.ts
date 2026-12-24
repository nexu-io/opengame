import { createContext } from 'react';
import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';

// The gallery is a route slot, but the live composer owns its draft and image attachments.
export const HomeSocialRemixContext = createContext<((draft: SuperAgentHandoffPayload) => void) | null>(null);
