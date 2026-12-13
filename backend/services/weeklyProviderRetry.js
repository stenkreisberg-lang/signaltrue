// A stable Resend idempotency key is used for every attempt. Only retry
// explicit rate-limit rejections. An ambiguous timeout needs reconciliation.
export async function sendWeeklyWithRetry(
  send,
  revalidate,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
) {
  for (let i = 0; i < 3; i++) {
    const { data, error, headers } = await send();
    if (!error && data?.id) return data.id;
    if (error?.name !== 'rate_limit_exceeded' || i === 2) break;
    const delay = Number(headers?.['retry-after'] || 2 ** i);
    if (!Number.isFinite(delay) || delay < 0 || delay > 60) break;
    await sleep(delay * 1000);
    await revalidate();
  }
  throw new Error('Report email provider did not confirm delivery');
}
