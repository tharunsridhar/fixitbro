import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/db.js";
import { createBooking } from "../src/services/bookingService.js";
import { at, futureDate, login, makeProviderWithService, makeUser, resetDb } from "./helpers.js";

beforeEach(async () => {
  await resetDb();
  vi.restoreAllMocks();
});

describe("provider schedule changes racing a booking", () => {
  it("rejects a booking when a day off lands after the slot check but before the insert", async () => {
    const s = await makeProviderWithService("pro@test.dev");
    const customer = await makeUser("CUSTOMER", "c1@test.dev");
    const date = futureDate(5);

    // Add the day off at the moment the booking transaction is about to start,
    // which is after the slot list was read and before the row is inserted.
    const realTransaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
    let injected = false;
    vi.spyOn(prisma, "$transaction").mockImplementation(((...args: unknown[]) => {
      if (!injected && typeof args[0] === "function") {
        injected = true;
        return prisma.availabilityException
          .create({ data: { providerId: s.profileId, date, note: "sudden day off" } })
          .then(() => realTransaction(...args));
      }
      return realTransaction(...args);
    }) as never);

    await expect(
      createBooking({ customerId: customer.id, serviceId: s.service.id, startAt: new Date(at(date, "10:00")), notes: "" }),
    ).rejects.toMatchObject({ status: 409, code: "SLOT_UNAVAILABLE" });

    expect(injected).toBe(true);
    expect(await prisma.booking.count()).toBe(0);
  });

  it("still books normally when the provider changes nothing", async () => {
    const s = await makeProviderWithService("pro@test.dev");
    const customer = await makeUser("CUSTOMER", "c1@test.dev");
    const date = futureDate(5);
    const out = await createBooking({
      customerId: customer.id,
      serviceId: s.service.id,
      startAt: new Date(at(date, "10:00")),
      notes: "",
    });
    expect(out.booking.status).toBe("PENDING");
  });

  it("keeps the provider's availability endpoints working after the change", async () => {
    await makeProviderWithService("pro@test.dev");
    const pro = await login("pro@test.dev");
    const date = futureDate(6);
    const off = await pro.post("/api/provider/exceptions").send({ date });
    expect(off.status).toBe(201);
    const rules = await pro.put("/api/provider/availability").send({ rules: [{ weekday: 1, startMin: 540, endMin: 600 }] });
    expect(rules.status).toBe(200);
    expect((await pro.delete(`/api/provider/exceptions/${off.body.exception.id}`)).status).toBe(204);
  });
});
