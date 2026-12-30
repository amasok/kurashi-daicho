import {
  accepts,
  type DocumentType,
  kindOf,
  type LinkInput,
  linksOf,
  MAX_TEXT_LENGTH,
  oneLine,
  type ProductLink,
  readLinkUrl,
  type UrlProblem,
} from '@torisetsu/domain/library';
import { type ReactNode, useId, useRef, useState } from 'react';
import { type ProductEntry, vaultOf, type WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import { editable } from './editing.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { DOCUMENT_NAMES, problemText, problemTextFor, URL_PROBLEMS } from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, TypeChoice, useAction, useShown } from './parts.tsx';
import { Missing } from './missing.tsx';

/** 貼ったリンクを直すか、外す */
export function LinkScreen({
  library,
  state,
  navigation,
  writable,
  entry,
  linkId,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  linkId: string;
}) {
  // 外したリンクの画面は、先に消える。その外側で見ておく
  const shown = useShown();
  const link = entry ? linksOf(entry.product).find(({ id }) => id === linkId) : undefined;
  /** 直し始めたときのもの */
  const [start, setStart] = useState(link);
  if (!start && link) setStart(link);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  const opened = editable(entry);
  if (!opened) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!link || !start) {
    return (
      <>
        <BackBar onBack={back} />
        <main className="column screen">
          <Heading>このリンクは見つかりません</Heading>
        </main>
      </>
    );
  }
  const { id, product } = opened;
  const finish = (problem: WriteProblem | null) => {
    if (!problem && shown()) back();
    return problem;
  };
  const removal = (
    <Confirm
      label="このリンクを外す"
      question={`「${oneLine(link.name)}」のリンクを外しますか。元の場所にある書類は消えません。外したリンクは「消したもの」に入らないので、また使うときは貼り直してください。`}
      answer="外す"
      disabled={!writable}
      problemText={problemText}
      action={async () => finish(await library.removeLink(id, link))}
    />
  );
  if (!accepts(kindOf(product), 'links')) {
    return (
      <>
        <BackBar title={<Heading>リンク</Heading>} onBack={back} />
        <main className="column screen">
          <p className="text written">{oneLine(link.name)}</p>
          <p className="aside">「人」には、リンクを入れない決まりです。外すことだけができます。</p>
          {removal}
        </main>
      </>
    );
  }
  const isMoved = start.type !== link.type || start.name !== link.name || start.url !== link.url;
  return (
    <LinkForm
      title="リンクを直す"
      product={product}
      start={start}
      shared={vaultOf(state, opened)?.isPersonal === false}
      writable={writable}
      onBack={back}
      onSave={async (input) => finish(await library.editLink(id, link, input))}
    >
      {isMoved && (
        <p role="alert" className="note written">
          ほかの画面か端末で、「<bdi>{oneLine(link.name)}</bdi>」({link.url})
          に変わっていました。保存すると、いまの入力に替わります。
        </p>
      )}
      {removal}
    </LinkForm>
  );
}

/** リンクの入力。URL の先は、確かめにも行かない */
export function LinkForm({
  title,
  product,
  start,
  type: firstType = 'manual',
  choice,
  shared,
  writable,
  onBack,
  onSave,
  children,
}: {
  title: string;
  product: ProductEntry['product'];
  /** 直すときの、いまのリンク */
  start?: ProductLink;
  /** 足すときに、選んでおく種類 */
  type?: DocumentType;
  /** 種類の下に出す、結び付ける保証の欄 */
  choice?: ReactNode;
  /** 共有の保管庫に入れる */
  shared: boolean;
  writable: boolean;
  onBack: () => void;
  onSave: (input: LinkInput) => Promise<WriteProblem | null>;
  children?: ReactNode;
}) {
  const [type, setType] = useState(start?.type ?? firstType);
  /** 打っていなければ、種類の名前にする */
  const [name, setName] = useState(
    start && start.name !== DOCUMENT_NAMES[start.type] ? start.name : null,
  );
  const [url, setUrl] = useState(start?.url ?? '');
  const [mistake, setMistake] = useState<UrlProblem | null>(null);
  const [busy, problem, run] = useAction();
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const submit = () => {
    if (busy || !writable) return;
    const { problem: found = null } = readLinkUrl(url);
    setMistake(found);
    if (found) {
      field.current?.focus();
      return;
    }
    run(() => onSave({ type, name: name?.trim() ? name : DOCUMENT_NAMES[type], url }));
  };
  const links = [...linksOf(product), { url }];
  return (
    <>
      <BackBar title={<Heading>{title}</Heading>} onBack={onBack} />
      <main className="column screen photo-form">
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <TypeChoice type={type} onChoose={setType} />
          {choice}
          <div className="field">
            <label htmlFor={`${id}-url`}>URL</label>
            <input
              ref={field}
              id={`${id}-url`}
              type="url"
              autoComplete="off"
              placeholder="https://"
              aria-invalid={mistake !== null}
              aria-describedby={`${id}-problem`}
              value={url}
              onChange={({ target }) => {
                setUrl(target.value);
                setMistake(null);
              }}
            />
            <div id={`${id}-problem`} role="alert">
              {mistake && <p className="problem">{URL_PROBLEMS[mistake]}</p>}
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${id}-name`}>書類の名前</label>
            <input
              id={`${id}-name`}
              type="text"
              autoComplete="off"
              maxLength={MAX_TEXT_LENGTH}
              value={name ?? DOCUMENT_NAMES[type]}
              onChange={({ target }) => {
                setName(target.value);
              }}
            />
          </div>
          <p className="note">
            書類は写さず、リンクだけを残します。開くにはネットがいります。元の場所で消したり移したりすると、開けなくなります。
          </p>
          {shared && (
            <p className="note">
              この保管庫を見られる人には、この URL
              も見えます。その人が書類を開けるかどうかは、元の場所の共有の設定で決まります。
            </p>
          )}
          <div className="stack push-down">
            <ProblemText problem={problem} text={problemTextFor({ ...product, links })} />
            <button
              type="submit"
              className="button button-main"
              aria-busy={busy}
              aria-disabled={busy || !writable}
            >
              {busy ? '保存しています' : '保存する'}
            </button>
          </div>
        </form>
        {children}
      </main>
    </>
  );
}
