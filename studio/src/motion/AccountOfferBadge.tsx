import { RiSparklingFill } from 'open-design-ui-studio/icons';

export function AccountOfferBadge({ label, detail, appearance = 'callout' }: {
  label: string; detail?: string; appearance?: 'inline' | 'callout' | 'compact';
}) {
  if (appearance === 'compact') return <span data-model-offer="" className="inline-flex items-center gap-1 text-xs text-(--od-accent)">
    <RiSparklingFill size={12} /><strong>{label}</strong>{detail && <span>{detail}</span>}
  </span>;
  return <span className={appearance === 'inline' ? 'om-account-offer' : 'om-account-offer om-account-offer-callout'}>
    <RiSparklingFill size={15} />
    <strong>{label}</strong>{detail && <span>{detail}</span>}
  </span>;
}
