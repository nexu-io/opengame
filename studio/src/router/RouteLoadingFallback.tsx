import { OpenDesignLoadingMark } from '../components/ui/OpenDesignLoadingMark';

export function RouteLoadingFallback() {
  return (
    <div className="motion-route-skeleton" role="status" aria-busy="true">
      <OpenDesignLoadingMark height={32} />
    </div>
  );
}
