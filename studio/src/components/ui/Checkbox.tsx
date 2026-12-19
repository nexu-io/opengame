import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import type { ComponentPropsWithoutRef } from 'react';
import { RemixIcon } from '../../icons/RemixIcons';

type Props = Pick<ComponentPropsWithoutRef<typeof BaseCheckbox.Root>, 'aria-label' | 'checked' | 'disabled' | 'onCheckedChange'> & {
  mixed?: boolean;
  roundedCheck?: boolean;
};

export function Checkbox({ mixed, roundedCheck, ...props }: Props) {
  return <BaseCheckbox.Root {...props} indeterminate={mixed} className="om-checkbox">
    <BaseCheckbox.Indicator>
      {roundedCheck && !mixed ? (
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M2.5 6.75 5.75 10 11.5 4.25" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : <RemixIcon name={mixed ? 'subtract-line' : 'check-line'} size={14} />}
    </BaseCheckbox.Indicator>
  </BaseCheckbox.Root>;
}
