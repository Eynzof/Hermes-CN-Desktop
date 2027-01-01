// Keep result order stable. On failure, let active transfers settle before
// the caller removes its temporary download directory.
export async function mapReleaseAssets(items, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await task(items[index]);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  }
  const workers = Array.from({ length: Math.min(4, items.length) }, worker);
  const failure = (await Promise.allSettled(workers)).find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return results;
}
