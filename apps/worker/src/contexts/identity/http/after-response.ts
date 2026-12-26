/** 応答を返し終えてから行う。送るかどうかで、応答までの時間を変えないため */
export async function afterResponse(task: () => Promise<void>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await task();
}
