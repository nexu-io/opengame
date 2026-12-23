import { SkeletonBlock } from 'open-design-ui/skeleton';
import type { CSSProperties } from 'react';
import { cn } from './cn';
import styles from './Skeleton.module.css';

/** Decorative loading geometry backed by `open-design-ui/skeleton`; the containing region owns its accessible status. */
export function Skeleton({ className = '', style, animated = true }: { className?: string; style?: CSSProperties; animated?: boolean }) {
  return (
    <SkeletonBlock
      animation={animated}
      className={cn('relative overflow-hidden rounded-md', styles.skeleton, className)}
      data-animated={animated || undefined}
      style={style}
    />
  );
}
