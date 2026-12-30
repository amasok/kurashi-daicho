/**
 * 渡された項目を、1 つ残らず取り出したことを、型で確かめる。取り出した残り (`...rest`) を渡す。
 * 項目を足して、取り出すのを忘れると、ここが型エラーになる。なければ、渡された値が黙って無視される。
 * 契約にある項目が、受け取る形にもあることは、test/mcp-argument-names.test.ts が確かめる
 */
export const allRead: (rest: Readonly<Record<string, never>>) => void = () => undefined;
