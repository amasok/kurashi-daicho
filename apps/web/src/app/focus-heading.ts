/** 押したボタンが消えたら、画面の見出しに移る */
export function focusHeading(): void {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) document.querySelector('h1')?.focus();
  });
}
