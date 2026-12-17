/** Display-only projections. An owner decides visibility before rendering each value.
 * No URL, bearer, file handle, decision callback or command may enter a card. */
export const CASE_FACT_CONTRACT = 1 as const;

export type CaseFactV1 =
  | { readonly kind: 'result'; readonly billed: string; readonly verifiedBilled: string;
      readonly expected: string; readonly difference: string; readonly currency: string; readonly unresolved: number }
  | { readonly kind: 'file'; readonly name: string; readonly revision: number }
  | { readonly kind: 'source'; readonly edition: string; readonly clause: string }
  | { readonly kind: 'decision'; readonly question: string }
  | { readonly kind: 'receipt'; readonly receipt: string }
  | { readonly kind: 'cost'; readonly credits: string | null };

export interface CaseFactOptionsV1 {
  readonly contractVersion: typeof CASE_FACT_CONTRACT;
  readonly language: 'ru' | 'en';
  readonly fact: CaseFactV1;
}

export interface CaseFactHandleV1 {
  dispose(): Promise<void>;
}
