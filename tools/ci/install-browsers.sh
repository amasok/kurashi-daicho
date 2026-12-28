#!/bin/bash
# テストのブラウザを入れる。CI だけで使う。使い方: install-browsers.sh chromium [webkit firefox]
# apt やダウンロードが返ってこないことがあるので、時間で切り、3 回まで試す。届いた分は残るので、続きから進む
set -u
for limit in 150 200 200; do
  timeout --kill-after=10 "$limit" npx playwright install --with-deps --only-shell "$@" && exit 0
  echo "ブラウザの準備に失敗 ($limit 秒まで待った)"
  # 切っても root の apt は残り、次の回がその鍵を待ち続ける
  sudo pkill -KILL -x 'apt|apt-get|dpkg' || true
  sudo dpkg --configure -a || true
  # 遅いのは初めの配布元 (Azure の写し) なので、次からは Ubuntu の本家を使う
  sudo sed -i '/azure\.archive\.ubuntu\.com/d' /etc/apt/apt-mirrors.txt || true
  # Chromium に要る部品は、GitHub の機械にほぼ初めから入っている。足りなければ、起動せずにテストが落ちる
  if [[ "$*" == chromium ]]; then
    echo "::warning::apt の部品を入れずに、ブラウザだけで進みます"
    timeout --kill-after=10 150 npx playwright install --only-shell chromium && exit 0
  fi
done
exit 1
