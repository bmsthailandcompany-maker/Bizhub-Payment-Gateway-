import type { Db } from "../db.ts";
import { now, tx } from "../db.ts";
import { newId } from "../ids.ts";
import { CardProviderError } from "../providers/card.ts";
import { PaymentError, type PaymentRow, type PaymentService } from "./payments.ts";
import type { WebhookService } from "./webhooks.ts";

export interface RefundRow {
  id: string;
  payment_id: string;
  merchant_id: string;
  livemode: number;
  amount: number;
  reason: string | null;
  /** "card": sent back through the card provider. "manual": the shop transferred it back itself. */
  kind: "card" | "manual";
  status: "succeeded" | "failed";
  provider_ref: string | null;
  failure_reason: string | null;
  created_by: string | null;
  created_at: string;
}

export function serializeRefund(r: RefundRow) {
  return {
    id: r.id,
    object: "refund",
    payment_id: r.payment_id,
    livemode: r.livemode === 1,
    amount: r.amount,
    reason: r.reason,
    kind: r.kind,
    status: r.status,
    failure_reason: r.failure_reason,
    created_by: r.created_by,
    created_at: r.created_at,
  };
}

/**
 * Refunds on paid payments, full or partial, never more than was paid.
 * Card payments are refunded through the card provider. PromptPay and bank transfers went straight
 * into the shop's own account, so the shop sends the money back itself and the gateway records it.
 */
export class RefundService {
  constructor(
    private readonly db: Db,
    private readonly payments: PaymentService,
    private readonly webhooks: WebhookService,
  ) {}

  list(paymentId: string): RefundRow[] {
    return this.db.prepare("SELECT * FROM refunds WHERE payment_id = ? ORDER BY created_at").all(paymentId) as unknown as RefundRow[];
  }

  async create(p: PaymentRow, input: { amount?: number; reason?: string | null }, createdBy: string): Promise<RefundRow> {
    if (p.status !== "succeeded") throw new PaymentError(409, "not_refundable", "คืนเงินได้เฉพาะรายการที่ชำระสำเร็จแล้ว");
    const id = newId("rf");
    const kind: RefundRow["kind"] = p.method === "card" ? "card" : "manual";

    // Reserve the amount first so two refunds at once can never give back more than was paid.
    const amount = tx(this.db, () => {
      const cur = this.payments.get(p.id)!;
      const left = cur.amount - (cur.refunded_amount ?? 0);
      const amt = input.amount ?? left;
      if (left <= 0) throw new PaymentError(409, "fully_refunded", "รายการนี้คืนเงินครบแล้ว");
      if (!Number.isInteger(amt) || amt < 1 || amt > left) {
        throw new PaymentError(400, "invalid_amount", `คืนเงินได้สูงสุด ${(left / 100).toFixed(2)} บาท`);
      }
      this.db.prepare("UPDATE payments SET refunded_amount = refunded_amount + ?, updated_at = ? WHERE id = ?").run(amt, now(), p.id);
      this.db
        .prepare(
          `INSERT INTO refunds (id, payment_id, merchant_id, livemode, amount, reason, kind, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'succeeded', ?, ?)`,
        )
        .run(id, p.id, p.merchant_id, p.livemode, amt, input.reason ?? null, kind, createdBy, now());
      return amt;
    });

    if (kind === "card") {
      try {
        if (!p.provider_ref) throw new CardProviderError("charge reference missing", true);
        const ref = await this.payments.cardProviderFor(p).refund(p.provider_ref, amount, `refund-${id}`);
        this.db.prepare("UPDATE refunds SET provider_ref = ? WHERE id = ?").run(ref, id);
      } catch (err) {
        // Give the reserved amount back and keep the failed attempt on record.
        const reason = err instanceof Error ? err.message.slice(0, 200) : "refund_failed";
        tx(this.db, () => {
          this.db.prepare("UPDATE refunds SET status = 'failed', failure_reason = ? WHERE id = ?").run(reason, id);
          this.db.prepare("UPDATE payments SET refunded_amount = refunded_amount - ? WHERE id = ?").run(amount, p.id);
        });
        throw new PaymentError(502, "refund_failed", "ผู้ให้บริการบัตรคืนเงินไม่สำเร็จ: " + reason);
      }
    }

    const refund = this.db.prepare("SELECT * FROM refunds WHERE id = ?").get(id) as unknown as RefundRow;
    const payment = this.payments.get(p.id)!;
    this.webhooks.emit(p.merchant_id, "payment.refunded", p.id, { ...this.payments.serialize(payment), refund: serializeRefund(refund) });
    return refund;
  }
}
