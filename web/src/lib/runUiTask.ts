export async function runUiTask(
  action: () => Promise<void>,
  failure: (cause: unknown) => void,
  finish: () => void,
) {
  try {
    await action();
  } catch (cause) {
    failure(cause);
  } finally {
    finish();
  }
}
