import { describe, expect, it } from "vitest";

import {
  isTerminalTwilioMessageStatus,
  mapTwilioStatusToMessageStatus,
  mapTwilioStatusToNotificationStatus,
  normalizeTwilioMessageStatus,
  shouldApplyMessageStatusTransition,
  shouldApplyNotificationStatusTransition,
} from "./twilioMessageStatus";

describe("twilio message status helpers", () => {
  it("normalizes Twilio status strings for matching", () => {
    expect(normalizeTwilioMessageStatus(" Delivered ")).toBe("delivered");
    expect(normalizeTwilioMessageStatus(undefined)).toBe("");
  });

  it("recognizes provider terminal statuses used for pricing reconciliation", () => {
    expect(isTerminalTwilioMessageStatus("sent")).toBe(true);
    expect(isTerminalTwilioMessageStatus("delivered")).toBe(true);
    expect(isTerminalTwilioMessageStatus("queued")).toBe(false);
  });

  it("maps Twilio provider status to app message state", () => {
    expect(mapTwilioStatusToMessageStatus("accepted")).toBe("queued");
    expect(mapTwilioStatusToMessageStatus("sending")).toBe("sending");
    expect(mapTwilioStatusToMessageStatus("sent")).toBe("sent");
    expect(mapTwilioStatusToMessageStatus("delivered")).toBe("delivered");
    expect(mapTwilioStatusToMessageStatus("undelivered")).toBe("undelivered");
    expect(mapTwilioStatusToMessageStatus("failed")).toBe("failed");
  });

  it("maps Twilio provider status to notification state", () => {
    expect(mapTwilioStatusToNotificationStatus("accepted")).toBe("sent");
    expect(mapTwilioStatusToNotificationStatus("delivered")).toBe("delivered");
    expect(mapTwilioStatusToNotificationStatus("undelivered")).toBe("failed");
  });

  it("keeps message terminal states from regressing", () => {
    expect(shouldApplyMessageStatusTransition("queued", "sending")).toBe(true);
    expect(shouldApplyMessageStatusTransition("sent", "delivered")).toBe(true);
    expect(shouldApplyMessageStatusTransition("delivered", "sent")).toBe(false);
    expect(shouldApplyMessageStatusTransition("failed", "delivered")).toBe(false);
    expect(shouldApplyMessageStatusTransition("sending", "queued")).toBe(false);
  });

  it("marks a WhatsApp message read, whichever of Twilio's callbacks comes first", () => {
    expect(mapTwilioStatusToMessageStatus("read")).toBe("read");
    expect(shouldApplyMessageStatusTransition("sending", "read")).toBe(true);
    expect(shouldApplyMessageStatusTransition("sent", "read")).toBe(true);
    expect(shouldApplyMessageStatusTransition("delivered", "read")).toBe(true);
    expect(shouldApplyMessageStatusTransition("read", "delivered")).toBe(false);
    expect(shouldApplyMessageStatusTransition("read", "read")).toBe(false);
    expect(shouldApplyMessageStatusTransition("failed", "read")).toBe(false);
    expect(shouldApplyMessageStatusTransition("undelivered", "read")).toBe(false);
    // It was priced once it was delivered.
    expect(isTerminalTwilioMessageStatus("read")).toBe(false);
  });

  it("keeps notification terminal states from regressing", () => {
    expect(shouldApplyNotificationStatusTransition("pending", "sent")).toBe(true);
    expect(shouldApplyNotificationStatusTransition("sent", "delivered")).toBe(true);
    expect(shouldApplyNotificationStatusTransition("delivered", "sent")).toBe(false);
    expect(shouldApplyNotificationStatusTransition("failed", "delivered")).toBe(false);
  });
});
