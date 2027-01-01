// 写真と PDF を足す画面だけで使う文。messages.ts は最初の塊に入るので、分けておく
import type { ImageProblem } from '@torisetsu/domain/library';
import type { PdfProblem } from '../application/pdf.ts';
import type { PhotoProblem } from '../application/photo.ts';
import type { SiteImageProblem } from '../application/site-images.ts';
import { PROBLEMS } from './messages.ts';

/** 写真を受け付けられない理由 */
export const PHOTO_PROBLEMS: Record<PhotoProblem, string> = {
  unsupported: 'この形式は使えません。JPEG か PNG の写真を選んでください。',
  heic: 'このブラウザでは HEIC の写真を開けません。JPEG で撮るか、JPEG に直してから選んでください。',
  'too-large': '写真が大きすぎます。5,000 万画素までの写真を選んでください。',
  broken: '写真を開けませんでした。ほかの写真を選んでください。',
};

const SITE_IMAGE_REFUSALS: Record<ImageProblem, string> = {
  not_found: '公式サイトに、ページか画像がもうありませんでした。',
  no_image: '公式サイトのページに、使える画像がありませんでした。',
  not_image: '公式サイトの画像は、使えない形式でした。',
  too_large: '公式サイトの画像は、10 MB を超えていました。',
  unknown_size: '公式サイトが、画像の大きさを伝えてきませんでした。',
  unreachable: '公式サイトにつながらないか、断られました。',
};

/** 公式サイトの画像を取ってこられなかった理由と、次にできること */
export function siteImageText(problem: SiteImageProblem): string {
  const instead = '写真を撮るか、選んでください。';
  if ('source' in problem) return SITE_IMAGE_REFUSALS[problem.source] + instead;
  if ('photo' in problem) return `公式サイトの画像を開けませんでした。${instead}`;
  switch (problem.code) {
    case 'daily-limit':
      return `今日は、公式サイトから取ってこられる回数に達しました。日本時間の朝 9 時を過ぎると、また使えます。いまは、${instead}`;
    case 'unreachable':
      return `つながらないので、公式サイトの画像を取ってこられませんでした。${instead}`;
    case 'trouble':
    case 'closed':
      return `公式サイトの画像を取ってこられませんでした。${instead}`;
    default:
      return PROBLEMS[problem.code];
  }
}

/** PDF を受け付けられない理由 */
export const PDF_PROBLEMS: Record<PdfProblem, string> = {
  'not-pdf': 'PDF ではないので、足せません。PDF のファイルを選んでください。',
  'too-large': 'PDF が大きすぎます。30 MB までの PDF を選んでください。',
  password: 'パスワードの付いた PDF は足せません。パスワードを外してから選んでください。',
  broken: 'PDF を開けませんでした。ファイルが壊れているかもしれません。',
  stalled: 'PDF を確かめるのに、時間がかかりすぎました。ほかの PDF を選んでください。',
  unavailable:
    'PDF を確かめる準備ができませんでした。つながっているときに、もう一度選んでください。',
};
