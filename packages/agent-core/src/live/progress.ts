import { fitToAppend } from "./directAnswer";

// Tools that change something. The next request on the call sees their results,
// so a changed request reschedules instead of booking twice. endCall isn't one:
// a call that goes on after it was cancelled, and the next request may end it again.
export const ACTION_TOOLS: ReadonlySet<string> = new Set(["bookAppointment", "requestAppointment", "requestAppointmentCancellation", "cancelAppointment", "rescheduleAppointment", "takeMessage", "transferCall"]);

type Results = ReadonlyArray<{ toolResults: ReadonlyArray<{ toolName: string; output: unknown }> }>;

export function succeeded(output: unknown): boolean {
  return typeof output === "object" && output !== null && (output as { ok?: unknown }).ok !== false;
}

/** What a request that failed had done by then, for the caller to hear, or undefined when it had changed nothing. */
export function doneBeforeFailing(steps: Results): string | undefined {
  const done = steps.flatMap((step) => step.toolResults).filter((result) => ACTION_TOOLS.has(result.toolName) && succeeded(result.output));
  return done.length ? fitToAppend(`The backend did what follows, then stopped before it could say so. It may not have done anything else the caller asked for.\n${done.map((result) => `- ${result.toolName}: ${JSON.stringify(result.output)}`).join("\n")}`) : undefined;
}

// What a quiet progress note tells GPT-Live a tool did while the caller's
// request isn't done yet (callController.ts's reportProgress). A tool that
// isn't here is named as it is.
export const PROGRESS: Record<string, string> = {
  findAvailability: "looked up open times",
  bookAppointment: "tried to book the appointment",
  requestAppointment: "tried to save the appointment request",
  requestAppointmentCancellation: "tried to save the cancellation request",
  lookupAppointmentForChange: "looked up the caller's appointment",
  verifyAppointmentForChange: "checked the caller's identity",
  sendAppointmentChangeOtp: "sent a verification code",
  verifyAppointmentChangeOtp: "checked the verification code",
  requestKeypadPasscode: "started the keypad PIN check",
  cancelAppointment: "tried to cancel the appointment",
  rescheduleAppointment: "tried to reschedule the appointment",
  recordTextPreference: "tried to save the caller's answer about texts",
  takeMessage: "tried to save the message",
  transferCall: "tried to transfer the call",
  searchKnowledge: "searched the business's documents",
  findWebAddress: "looked up the web address",
};
