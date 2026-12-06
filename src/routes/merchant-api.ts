import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PosStore } from "../pos/store.ts";
import { type RefundService, serializeRefund } from "../services/refunds.ts";
const posProductSchema = z.object({ name: z.string().trim().min(1).max(200), priceSatang: z.number().int().nonnegative(), costSatang: z.number().int().nonnegative().default(0) });
const posQrSchema = z.object({ promptpayId: z.string().regex(/^[0-9]{10,15}$/) });
const posOrderSchema = z.object({ items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().positive().max(10000) })).min(1).max(100) });
const posExpenseSchema = z.object({ category: z.string().trim().min(1).max(100), amountSatang: z.number().int().nonnegative() });
import type { MerchantService } from "../services/merchants.ts";
import { serializeMerchant } from "../services/merchants.ts";
import type { PaymentService } from "../services/payments.ts";
import { PaymentError } from "../services/payments.ts";
import type { SlipService } from "../services/slips.ts";
import { merchantAuth } from "./auth.ts";
import { createPaymentSchema, listPaymentsQuery, rejectSchema, simulateSchema } from "./schemas.ts";

export async function merchantApiRoutes(
  app: FastifyInstance,
  opts: { merchants: MerchantService; payments: PaymentService; slips: SlipService; pos: PosStore; refunds: RefundService },
) {
  const { merchants, payments, slips, pos, refunds } = opts;
  app.addHook("preHandler", merchantAuth(merchants));

  const own = (req: { merchant?: { id: string }; livemode?: boolean }, id: string) =>
    payments.expireIfDue(payments.getForMerchant(id, req.merchant!.id, req.livemode!));

  app.get("/v1/merchant", async (req) => ({
    ...serializeMerchant(req.merchant!),
    livemode: req.livemode,
    webhook_secret: req.merchant!.webhook_secret,
  }));

  app.post("/v1/payments", async (req, reply) => {
    const input = createPaymentSchema.parse(req.body);
    const rawKey = req.headers["idempotency-key"];
    const idempotencyKey = typeof rawKey === "string" && rawKey.length > 0 ? rawKey.slice(0, 255) : undefined;
    const payment = payments.create(req.merchant!, req.livemode!, input, idempotencyKey);
    return reply.code(201).send(payments.serialize(payment));
  });

  app.get("/v1/payments", async (req) => {
    const q = listPaymentsQuery.parse(req.query);
    const rows = payments.list(
      { merchantId: req.merchant!.id, livemode: req.livemode!, status: q.status, reference: q.reference },
      q.limit + 1,
      q.starting_after,
    );
    return {
      object: "list",
      data: rows.slice(0, q.limit).map((p) => payments.serialize(p)),
      has_more: rows.length > q.limit,
    };
  });

  app.get<{ Params: { id: string } }>("/v1/payments/:id", async (req) => payments.serialize(own(req, req.params.id)));

  const refundSchema = z.object({ amount: z.number().int().min(1).optional(), reason: z.string().trim().max(255).optional() });
  app.post<{ Params: { id: string } }>("/v1/payments/:id/refunds", async (req, reply) => {
    const body = refundSchema.parse(req.body ?? {});
    const r = await refunds.create(own(req, req.params.id), body, "api");
    return reply.code(201).send(serializeRefund(r));
  });
  app.get<{ Params: { id: string } }>("/v1/payments/:id/refunds", async (req) => ({
    object: "list",
    data: refunds.list(own(req, req.params.id).id).map(serializeRefund),
  }));

  app.post<{ Params: { id: string } }>("/v1/payments/:id/cancel", async (req) => {
    own(req, req.params.id);
    return payments.serialize(payments.transition(req.params.id, "cancelled"));
  });

  // PromptPay and bank transfers settle directly into the merchant's account, so the
  // merchant confirms receipt (typically after checking the uploaded slip).
  app.post<{ Params: { id: string } }>("/v1/payments/:id/approve", async (req) =>
    payments.serialize(payments.approve(own(req, req.params.id))),
  );

  app.post<{ Params: { id: string } }>("/v1/payments/:id/reject", async (req) => {
    const p = own(req, req.params.id);
    const { reason } = rejectSchema.parse(req.body ?? {});
    return payments.serialize(payments.reject(p, reason));
  });

  app.get<{ Params: { id: string } }>("/v1/payments/:id/slip", async (req, reply) => {
    const slip = payments.readSlip(own(req, req.params.id));
    if (!slip) throw new PaymentError(404, "not_found", "No slip uploaded for this payment");
    return reply.type(slip.mime).header("Cache-Control", "private, no-store").send(slip.data);
  });

  app.get<{ Params: { id: string } }>("/v1/payments/:id/slip-checks", async (req) => ({
    object: "list",
    data: slips.history(own(req, req.params.id).id),
  }));

  app.post<{ Params: { id: string } }>("/v1/payments/:id/simulate", async (req) => {
    if (req.livemode) throw new PaymentError(400, "test_mode_only", "Simulation is only available with test keys");
    const p = own(req, req.params.id);
    const { status } = simulateSchema.parse(req.body);
    return payments.serialize(
      payments.transition(p.id, status, status === "failed" ? { failure_reason: "simulated_failure" } : {}),
    );
  });
  // Phase 1 POS: authenticated merchant API keys only; all records scoped to req.merchant.
  app.get("/v1/pos/products", async (req) => ({ data: pos.products(req.merchant!.id, req.livemode!) }));
  app.post("/v1/pos/products", async (req, reply) => {
    const body = posProductSchema.parse(req.body);
    const id = pos.product(req.merchant!.id, body.name, body.priceSatang, body.costSatang, req.livemode!);
    return reply.code(201).send({ id });
  });
  app.put("/v1/pos/qr", async (req) => {
    const body = posQrSchema.parse(req.body);
    pos.qr(req.merchant!.id, body.promptpayId, req.livemode!);
    return { saved: true, ownerVerified: false, paymentAutoConfirmed: false };
  });
  app.post("/v1/pos/orders", async (req, reply) => {
    const body = posOrderSchema.parse(req.body);
    const id = pos.order(req.merchant!.id, body.items, req.livemode!);
    return reply.code(201).send({ id, status: "open" });
  });
  app.post<{ Params: { id: string } }>("/v1/pos/orders/:id/confirm-cash", async (req) => {
    pos.cash(req.merchant!.id, req.params.id, req.livemode!);
    return { id: req.params.id, status: "paid", tender: "cash" };
  });
  app.post("/v1/pos/expenses", async (req, reply) => {
    const body = posExpenseSchema.parse(req.body);
    pos.expense(req.merchant!.id, body.category, body.amountSatang, req.livemode!);
    return reply.code(201).send({ recorded: true });
  });
  app.get("/v1/pos/summary", async (req) => pos.summary(req.merchant!.id, req.livemode!));

}
