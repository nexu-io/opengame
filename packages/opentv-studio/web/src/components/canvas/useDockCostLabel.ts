import { useEffect, useState } from 'react';
import { buildMediaEstimateRequest, isVideoConditionedEstimate } from '@shared/media-estimate';
import { computeEstimatedCostUsd, isLiteModelId, quoteModelGenerationCostUsd } from '@shared/model-presets';
import { isLocalCodingAgentModel } from '@shared/local-agent-models';
import { audioGenerationPrompt } from '@shared/node-validation';
import type { CanvasDocument, CanvasNode, ModelDescriptor } from '@shared/types';
import { cloudScope, isCloud } from '@/api/cloud';
import { tvMembership } from '@/i18n/tvMembership';
import { apiFetch } from '@/api/transport';
import { useAppStore } from '@/store/useAppStore';
import { canQuoteAudioModel } from './nodeModelAvailability';

function buildCloudEstimatePayload(
  node: CanvasNode,
  model: ModelDescriptor | undefined,
  canvas?: CanvasDocument,
  ratio?: string,
  assets?: import('@shared/types').AssetRef[],
  promptLength?: number,
): Record<string, unknown> | undefined {
  if (!model) return undefined;
  const standard = buildMediaEstimateRequest(node, model, canvas, ratio, assets);
  if (standard) {
    return { ...standard, nodeType: node.type };
  }
  if (!isCloud()) return undefined;
  // In cloud mode, also quote image-to-image, default-resolution media, and audio nodes via
  // POST /api/opentv/models/estimate so the Generate button displays live credits seamlessly.
  const resolution =
    node.data.resolution ??
    model.capabilities?.defaultResolution ??
    (node.type === 'image' ? '1K' : node.type === 'video' ? '720p' : undefined);
  const aspectRatio = node.data.aspectRatio ?? ratio ?? '9:16';
  if (node.type === 'image') {
    const inputImages = (node.data.inputAssets?.length ?? 0) +
      (canvas?.edges.filter((e) => e.target === node.id).length ?? 0);
    return {
      model: model.id,
      nodeType: 'image',
      ...(resolution ? { resolution } : {}),
      aspectRatio,
      ...(inputImages > 0 ? { inputImages } : {}),
    };
  }
  if (node.type === 'video') {
    const duration = node.data.durationSec ?? model.capabilities?.defaultDuration ?? 5;
    return {
      model: model.id,
      nodeType: 'video',
      ...(resolution ? { resolution } : {}),
      aspectRatio,
      duration,
      ...(node.data.generateAudio !== undefined ? { generateAudio: node.data.generateAudio } : {}),
    };
  }
  if (node.type === 'audio') {
    const dialogueText = audioGenerationPrompt(node, canvas).trim();
    const chars = promptLength ?? Array.from(dialogueText).length;
    return {
      model: model.id,
      nodeType: 'audio',
      ...(node.data.mode ? { mode: node.data.mode } : {}),
      ...(node.data.durationSec ? { duration: node.data.durationSec } : {}),
      ...(chars > 0 ? { inputCharacters: chars } : {}),
    };
  }
  return undefined;
}

function useMediaEstimate(
  node: CanvasNode,
  model: ModelDescriptor | undefined,
  canvas?: CanvasDocument,
  promptLength?: number,
) {
  const scope = useAppStore(
    (state) => state.accountStatus?.accountScope ?? state.accountStatus?.workspaceId ?? (isCloud() ? cloudScope()?.id : undefined),
  );
  const projectId = useAppStore(state => state.activeProjectId);
  const ratio = useAppStore(state => state.getActiveProject()?.aspectRatio);
  const assets = useAppStore(state => (projectId ? state.projectAssets[projectId] : undefined));
  const request = model && buildCloudEstimatePayload(node, model, canvas, ratio, assets, promptLength);
  const body = request && JSON.stringify(request);
  const [quote, setQuote] = useState<{
    scope: string; body: string; costUsd: number; credits?: number; waived?: boolean; concurrency?: number; until?: number;
  }>();
  const [nonce, retry] = useState(0);
  // Keep a matching quote during refresh, but never past its actual expiry,
  // even when the next request hangs. Timer setup must stay outside state updaters.
  useEffect(() => {
    const until = quote?.until;
    if (!until) return;
    let timer: number;
    const expire = () => {
      const remaining = until - Date.now();
      if (remaining > 0) timer = window.setTimeout(expire, Math.min(remaining, 2_147_483_647));
      else setQuote(current => current?.until === until ? undefined : current);
    };
    expire();
    return () => window.clearTimeout(timer);
  }, [quote?.until]);
  useEffect(() => {
    setQuote(prev => prev?.scope === scope && prev?.body === body ? prev : undefined);
    if (!scope || !body) return;
    const controller = new AbortController();
    let expiry: number | undefined;
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch('/models/estimate', {
          method: 'POST', body, signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'X-OpenTV-Account-Scope': scope },
        });
        if (controller.signal.aborted) return;
        if (response.status !== 200) {
          setQuote(undefined);
          return;
        }
        const { costUsd, credits, waived, concurrency, expiresAt } = await response.json();
        if (controller.signal.aborted) return;
        const until = typeof expiresAt === 'string' ? Date.parse(expiresAt) : Number.NaN;
        const validConcurrency = concurrency === undefined
          ? undefined
          : Number.isSafeInteger(concurrency) && concurrency > 0 ? concurrency : null;
        const parsedCredits = typeof credits === 'number' && Number.isSafeInteger(credits) && credits >= 0 ? credits : undefined;
        if ((costUsd === 0 || waived === true) && validConcurrency !== null && (isCloud() || until > Date.now())) {
          const nextUntil = Number.isFinite(until) && until > Date.now() ? until : undefined;
          setQuote({
            scope,
            body,
            costUsd: 0,
            credits: 0,
            waived: true,
            ...(validConcurrency ? { concurrency: validConcurrency } : {}),
            ...(nextUntil ? { until: nextUntil } : {}),
          });
          if (nextUntil) expiry = window.setTimeout(() => retry(n => n + 1), Math.min(nextUntil - Date.now(), 60000));
        } else if (Number.isFinite(costUsd) && costUsd > 0) {
          if (expiresAt !== undefined && !(until > Date.now())) {
            setQuote(undefined);
            return;
          }
          const nextUntil = Number.isFinite(until) ? until : undefined;
          setQuote({
            scope,
            body,
            costUsd,
            ...(parsedCredits !== undefined ? { credits: parsedCredits } : {}),
            ...(nextUntil ? { until: nextUntil } : {}),
          });
          if (nextUntil) expiry = window.setTimeout(() => retry(n => n + 1), Math.min(nextUntil - Date.now(), 60000));
        } else {
          setQuote(undefined);
        }
      } catch {
        if (!controller.signal.aborted) setQuote(undefined);
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      controller.abort();
    };
  }, [scope, body, nonce]);
  return quote && quote.scope === scope && quote.body === body && (!quote.until || quote.until > Date.now()) ? quote : undefined;
}

interface DockQuote {
  node: CanvasNode;
  canvas?: CanvasDocument;
  models: ModelDescriptor[];
  modelId?: string;
  model?: ModelDescriptor;
  promptLength: number;
  blocked: boolean;
  catalogReady: boolean;
  atlasHasApiKey: boolean;
}

export function useDockCostLabel({
  node, canvas, models, modelId, model, promptLength, blocked, catalogReady, atlasHasApiKey,
}: DockQuote) {
  const cloud = model?.providerKind === 'opendesign-account' || (!model && modelId?.startsWith('opendesign:')) || isCloud();
  const lite = isLiteModelId(modelId ?? '');
  const media = node.type === 'image' || node.type === 'video' || (isCloud() && node.type === 'audio');
  const online = useMediaEstimate(
    node,
    media && cloud && !blocked && catalogReady && (!lite || isCloud()) ? model : undefined,
    canvas,
    promptLength,
  );
  const text = tvMembership[useAppStore(s => s.locale)];
  if (blocked || node.type === 'editor') return '';
  if (isLocalCodingAgentModel(modelId, model?.providerId)) return '';
  const audio = node.type === 'audio';
  if (audio && !isCloud() && (!promptLength || !model || !canQuoteAudioModel(node.data, model, models))) return '';
  if (media && !isCloud() && !atlasHasApiKey && (!model || model.providerKind === 'atlascloud')) return '';
  if ((cloud && (!catalogReady || !model)) || (lite && !isCloud() && model && !isLiteModelId(model.id))) return '';
  const { durationSec, resolution, batchCount } = node.data;
  const count = Math.max(1, Math.min(4, Math.round(batchCount ?? 1)));
  if (online?.waived) {
    const prefix = count > 1 ? text.costEach : text.cost;
    return online.concurrency ? prefix + ' $0 · ' + text.concurrent(online.concurrency) : prefix + ' $0';
  }
  if (isCloud() && typeof online?.credits === 'number' && online.credits > 0) {
    return `⚡${online.credits * count}`;
  }
  // Never fall back to catalog per-output-second rates when a cloud video-conditioned node has no live estimate.
  if (cloud && !lite && !online && isVideoConditionedEstimate(node, canvas)) return '';
  const unitCost = model
    ? online?.costUsd ?? quoteModelGenerationCostUsd(model, { durationSec, resolution, charCount: promptLength })
    : modelId && computeEstimatedCostUsd(modelId, { durationSec });
  const cost = unitCost ? unitCost * count : 0;
  if (cost) return `~$${cost < 0.001 ? Number(cost.toPrecision(3)) : cost.toFixed(3)}`;
  return '';
}
