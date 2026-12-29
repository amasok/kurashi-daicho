import type { Disposal, NewerProduct, Product } from './product.ts';

/** どうやって手放したか */
export const DISPOSAL_WAYS = ['sold', 'given', 'discarded', 'matured'] as const;
export type DisposalWay = (typeof DISPOSAL_WAYS)[number];

export const DISPOSAL_NAMES: Record<DisposalWay, string> = {
  sold: '売った',
  given: '譲った',
  discarded: '捨てた',
  matured: '満期で返ってきた',
};

export const isKnownHow = (how: string): how is DisposalWay =>
  DISPOSAL_WAYS.some((known) => known === how);

/** 手放した記録。1 つ前の画面で取り消すと `disposedOn` だけが消えるので、日がなければ、ないものとする */
export const disposalOf = ({
  disposedOn,
  disposal,
}: Pick<Product | NewerProduct, 'disposedOn' | 'disposal'>): Disposal | undefined =>
  disposedOn === undefined ? undefined : disposal;
