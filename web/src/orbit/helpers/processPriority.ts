// Stable sort keeps the owner's order within a priority class.
export function processPriority(state: {
  approval?: boolean;
  input?: boolean;
  active?: boolean;
  connecting?: boolean;
  failed?: boolean;
  waiting?: boolean;
}) {
  if (state.approval) return 0;
  if (state.input) return 1;
  if (state.active) return 2;
  if (state.connecting) return 3;
  if (state.failed) return 4;
  return state.waiting ? 5 : 6;
}
