import type { HouseholdState } from '../contexts/household/index.ts';
import {
  dateText,
  PERSONAL_NAME,
  vaultText,
  vaultTitle,
} from '../contexts/household/ui/messages.ts';
import {
  JOIN_PATH,
  NEW_PATH,
  receivedPath,
  vaultPath,
} from '../contexts/household/ui/navigation.ts';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { isInUse, type LibraryState } from '../contexts/library/index.ts';
import { calledName } from '../contexts/library/ui/messages.ts';
import { productPath } from '../contexts/library/ui/navigation.ts';
import { Link } from './link.tsx';

/** 設定の「保管庫」。自分だけの保管庫と、入っている共有の保管庫 */
export function VaultsSection({
  state: { list },
  personalId,
  online,
}: {
  state: HouseholdState;
  personalId: string | undefined;
  online: boolean;
}) {
  const known = typeof list === 'object' ? list : null;
  return (
    <section>
      <div className="section-head">
        <h2 className="subheading">保管庫</h2>
        {known?.enabled && <Link to={NEW_PATH}>作る</Link>}
      </div>
      <ul className="rows">
        {personalId !== undefined && (
          <VaultRow to={vaultPath(personalId)} name={PERSONAL_NAME} text="あなただけ" />
        )}
        {known?.households.map((household) => (
          <VaultRow
            key={household.id}
            to={vaultPath(household.id)}
            name={household.name ?? vaultTitle(household)}
            text={vaultText(household)}
          />
        ))}
        {known?.received.map(({ household, expiresAt }) => (
          <VaultRow
            key={household}
            to={receivedPath(household)}
            name="招待が届いています"
            text={`${dateText(expiresAt)}まで`}
          />
        ))}
      </ul>
      {!known && (
        <p className="aside">
          {!online
            ? '共有の保管庫は、つながっているときに出ます。'
            : list === 'failed'
              ? '共有の保管庫を、いまは確かめられません。'
              : '共有の保管庫を確かめています。'}
        </p>
      )}
      {known !== null && known.waiting > 0 && (
        <p className="note">
          参加を申し込んでいます。オーナーが認めると、ここに出ます。長く待つときは、オーナーに確かめてください。
        </p>
      )}
      {known?.enabled && (
        <Link to={JOIN_PATH} className="text-link">
          招待のリンクを貼る
        </Link>
      )}
    </section>
  );
}

function VaultRow({ to, name, text }: { to: string; name: string; text: string }) {
  return (
    <li>
      <Link to={to}>
        <div>
          <strong>{name}</strong>
          <span>{text}</span>
        </div>
        <Icon name="forward" size={20} />
      </Link>
    </li>
  );
}

/** 保管庫に入っているもの。使っているものだけを、名前の順に出す */
export function VaultContents({ products, vaultId }: { products: LibraryState; vaultId: string }) {
  const found = products.entries
    .filter((entry) => entry.vaultId === vaultId && isInUse(entry))
    .map(({ id, product }) => ({ id, name: calledName(product), kind: product.maker }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return (
    <section>
      <h2 className="subheading">入っているもの</h2>
      {found.length === 0 ? (
        <p className="aside">{products.complete ? 'まだ何もありません。' : '受け取っています。'}</p>
      ) : (
        <ul className="rows">
          {found.map(({ id, name, kind }) => (
            <li key={id}>
              <Link to={productPath(id)}>
                <div>
                  <strong>{name}</strong>
                  {kind && <span>{kind}</span>}
                </div>
                <Icon name="forward" size={20} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
