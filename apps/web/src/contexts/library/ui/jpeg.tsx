import type { Bytes } from '@torisetsu/crypto';
import { kindOf, pictureOf, type Product } from '@torisetsu/domain/library';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readThumbnail } from '../application/thumbnail.ts';
import { ProductPicture } from './pictures.tsx';

/** 形を確かめた JPEG を出す。画像としてだけ開き、出し終わったらメモリから放す */
export function Jpeg({
  bytes,
  alt,
  className,
  onBroken,
}: {
  bytes: Bytes;
  alt: string;
  className?: string;
  onBroken?: () => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    if (image.current) image.current.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [bytes]);
  return <img ref={image} alt={alt} className={className} draggable={false} onError={onBroken} />;
}

/** 製品の写真。付けていなければ、名前に合う絵 */
export function ProductImage({
  product,
  width,
}: {
  product: Pick<Product, 'kind' | 'name' | 'documents' | 'picture' | 'asset'>;
  width: number;
}) {
  const text = pictureOf(product)?.thumbnail;
  const bytes = useMemo(() => (text === undefined ? null : readThumbnail(text)), [text]);
  const [broken, setBroken] = useState<Bytes | null>(null);
  if (!bytes || bytes === broken) {
    const { name, asset } = product;
    return <ProductPicture {...{ name, asset, width }} kind={kindOf(product)} />;
  }
  return (
    <span className="photo" style={{ width, height: Math.round((width * 110) / 120) }}>
      <Jpeg
        bytes={bytes}
        alt=""
        onBroken={() => {
          setBroken(bytes);
        }}
      />
    </span>
  );
}
