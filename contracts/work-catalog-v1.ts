/** Optional controls over existing host rows. The kit has no transport,
 * no identifiers and no callback that can start a job or a paid action. */
export const WORK_CATALOG_KINDS = ['agents', 'models', 'skills', 'tasks', 'schedules'] as const;
export type WorkCatalogKind = typeof WORK_CATALOG_KINDS[number];

export interface WorkCatalogOptionsV1 {
  readonly contractVersion: 1;
  readonly kind: WorkCatalogKind;
  /** Labels are localized by the host. Mode lists have keyboard navigation only. */
  readonly search: string;
  readonly empty: string;
}

export interface WorkCatalogHandleV1 {
  /** Re-read host-owned rows after a synchronous render. DOM updates are also observed. */
  refresh(): void;
  /** Remove the filter and every visual mark. Safe to call repeatedly. */
  dispose(): void;
}
