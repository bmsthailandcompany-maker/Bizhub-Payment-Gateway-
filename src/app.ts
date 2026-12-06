import { siteRoutes } from "./routes/site.ts";
import { docsRoutes } from "./routes/docs.ts";
import { downloadRoutes } from "./routes/downloads.ts";
import { HealthService } from "./services/health.ts";
import { statusRoutes } from "./routes/status.ts";
import { RefundService } from "./services/refunds.ts";
import { precheckSlip } from "./slip/precheck.ts";
import { AccountService } from "./services/account.ts";
import { EmailService, loadEmailConfig } from "./services/email.ts";
import { accountRoutes } from "./routes/account.ts";
import { loadVapidKeys, PushService } from "./services/push.ts";
import multipart from "@fastify/multipart";
import { migratePos, PosStore } from "./pos/store.ts";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { openDb } from "./db.ts";
import { type CardProvider, MockCardProvider, OmiseCardProvider } from "./providers/card.ts";
import { adminRoutes } from "./routes/admin.ts";
import { checkoutRoutes, MAX_SLIP_BYTES } from "./routes/checkout.ts";
import { adminConsoleRoutes } from "./routes/admin-console.ts";
import { assetRoutes } from "./routes/assets.ts";
import { pwaRoutes } from "./routes/pwa.ts";
import { installRoutes } from "./routes/install.ts";
import { bankNotifyRoutes } from "./routes/bank.ts";
import { legalRoutes } from "./routes/legal.ts";
import { noticeRoutes } from "./routes/notice.ts";
import { signupRoutes } from "./routes/signup.ts";
import { KycService } from "./services/kyc.ts";
import { BillingService } from "./services/billing.ts";
import { BankService } from "./services/bank.ts";
import { MaintenanceService } from "./services/maintenance.ts";
import { dashboardRoutes } from "./routes/dashboard.ts";
import { AuditService } from "./services/audit.ts";
import { LoginLimiter, SessionService } from "./services/sessions.ts";
import { UserService } from "./services/users.ts";
import { merchantApiRoutes } from "./routes/merchant-api.ts";
import { MerchantService } from "./services/merchants.ts";
import { PaymentError, PaymentService } from "./services/payments.ts";
import { SlipService } from "./services/slips.ts";
import { WebhookService } from "./services/webhooks.ts";
import { EasySlipVerifier } from "./slip/easyslip.ts";
import { MockSlipVerifier } from "./slip/mock.ts";
import { SlipOkVerifier } from "./slip/slipok.ts";
import type { SlipVerifier } from "./slip/types.ts";

export interface AppDeps {
  db?: Db;
  fetchImpl?: typeof fetch;
  liveCardProvider?: CardProvider | null;
  liveSlipVerifier?: SlipVerifier | null;
  /** Host lookup used to keep webhooks off private addresses. */
  resolveHost?: import("./services/webhooks.ts").ResolveHost;
  logger?: boolean;
  /** Replaces the slip pre-check (tests). */
  slipPrecheck?: typeof precheckSlip;
  /** Replaces the Web Push delivery (tests). */
  pushSender?: import("./services/push.ts").PushSender;
}

export interface Gateway {
  app: FastifyInstance;
  db: Db;
  merchants: MerchantService;
  payments: PaymentService;
  webhooks: WebhookService;
  slips: SlipService;
  users: UserService;
  audit: AuditService;
  bank: BankService;
  maintenance: MaintenanceService;
  billing: BillingService;
  push: PushService;
  account: AccountService;
  email: EmailService;
  refunds: RefundService;
  health: HealthService;
  /** Runs one round of background work (expiry sweep + webhook delivery). */
  runJobs(): Promise<void>;
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<Gateway> {
  const db = deps.db ?? openDb(config.dataDir);
  migratePos(db);
  const pos = new PosStore(db);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const liveCard =
    deps.liveCardProvider !== undefined
      ? deps.liveCardProvider
      : config.omise
        ? new OmiseCardProvider(config.omise.secretKey, fetchImpl)
        : null;

  const sv = config.slipVerifier;
  const liveSlip =
    deps.liveSlipVerifier !== undefined
      ? deps.liveSlipVerifier
      : sv?.provider === "easyslip"
        ? new EasySlipVerifier(sv.apiKey, sv.baseUrl, fetchImpl)
        : sv?.provider === "slipok"
          ? new SlipOkVerifier(sv.branchId, sv.apiKey, fetchImpl)
          : null;

  const webhooks = new WebhookService(db, fetchImpl, {
    allowPrivate: config.webhookAllowPrivate ?? false,
    // With an injected fetch (tests) no real request leaves the process, so skip real DNS lookups.
    resolveHost: deps.resolveHost ?? (deps.fetchImpl ? async () => ["203.0.113.10"] : undefined),
  });
  const merchants = new MerchantService(db);
  const payments = new PaymentService(db, config, webhooks, { test: new MockCardProvider(), live: liveCard });
  const refunds = new RefundService(db, payments, webhooks);
  const slips = new SlipService(db, payments, merchants, { test: new MockSlipVerifier(), live: liveSlip },
    config.slipPrecheck === false ? null : deps.slipPrecheck ?? precheckSlip);
  const users = new UserService(db);
  const sessions = new SessionService(db, config.adminToken, config.requireAdmin2fa);
  const audit = new AuditService(db);
  const limiter = new LoginLimiter();
  const bank = new BankService(db, payments, audit);
  const kyc = new KycService(db, merchants, users, config.dataDir);
  const email = new EmailService(db, config.email ?? loadEmailConfig(), fetchImpl);
  const account = new AccountService(db, users, sessions, email, config.publicBaseUrl);
  const push = new PushService(db, payments, loadVapidKeys(config.dataDir), deps.pushSender);
  const billing = new BillingService(db, merchants, payments, config.billing ?? {
    vatRateBps: 700,
    dueDays: 7,
    billingMerchantId: null,
    issuer: { name: config.operatorName ?? "ผู้ให้บริการระบบ Bizhub", taxId: null, address: null },
  });
  billing.onIssued((inv, m) => account.notifyInvoice(inv, m));
  const maintenance = new MaintenanceService(db, {
    dataDir: config.dataDir,
    slipDir: payments.slipDir,
    slipRetentionDays: config.slipRetentionDays ?? 0,
    backupIntervalHours: config.backupIntervalHours ?? 0,
    backupKeep: config.backupKeep ?? 14,
    offsite: config.offsiteBackup ?? null,
    fetchImpl,
  });
  const health = new HealthService(db, {
    dataDir: config.dataDir,
    backupIntervalHours: config.backupIntervalHours ?? 0,
    workerIntervalMs: config.workerIntervalMs,
    // OPS_ALERT_EMAIL (comma separated), otherwise every active top-level admin.
    alertTo: () => config.opsAlertEmails?.length
      ? config.opsAlertEmails
      : (db.prepare("SELECT email FROM admin_users WHERE role = 'superadmin' AND active = 1").all() as { email: string }[]).map((r) => r.email),
  }, maintenance, email);

  const app = Fastify({
    logger: deps.logger ?? true,
    bodyLimit: 1024 * 1024,
    // Only our own proxy hop is trusted for the client IP. Fastify accepts a hop count at runtime
    // (trust the nth hop); its typings only list the other forms.
    trustProxy: (config.trustProxy ?? 1) as boolean,
  });
  await app.register(multipart, { limits: { fileSize: MAX_SLIP_BYTES, files: 1, fields: 5 } });

  // Visitors who type the bare domain (bizhubpay.com) land on the canonical www host from PUBLIC_BASE_URL,
  // so session cookies and payment links always use one host. Health checks are never redirected.
  const canonical = new URL(config.publicBaseUrl);
  if (canonical.hostname.startsWith("www.")) {
    const bare = canonical.hostname.slice(4);
    app.addHook("onRequest", async (req, reply) => {
      if (req.hostname.split(":")[0].toLowerCase() !== bare || req.url === "/health") return;
      return reply.redirect(canonical.origin + req.url, req.method === "GET" || req.method === "HEAD" ? 301 : 308);
    });
  }

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof PaymentError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Invalid request",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
      });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: { code: "bad_request", message: (err as Error).message } });
    }
    req.log.error(err);
    return reply.code(500).send({ error: { code: "internal_error", message: "Internal server error" } });
  });

  app.get("/health", async () => ({ ok: true }));
  await app.register(merchantApiRoutes, { merchants, payments, slips, pos, refunds });
  await app.register(adminRoutes, { db, adminToken: config.adminToken, merchants, payments });
  await app.register(assetRoutes);
  await app.register(pwaRoutes);
  await app.register(installRoutes);
  await app.register(accountRoutes, { account });
  await app.register(statusRoutes, { health });
  const site = { billing, signupEnabled: config.signupEnabled ?? false, contact: config.operatorContact ?? null, operatorName: config.operatorName ?? "BIZHUB PAY", publicBaseUrl: config.publicBaseUrl };
  await app.register(siteRoutes, site);
  await app.register(docsRoutes, { ...site, publicBaseUrl: config.publicBaseUrl });
  await app.register(downloadRoutes);
  await app.register(dashboardRoutes, {
    db,
    refunds,
    account,
    push,
    merchants,
    payments,
    slips,
    users,
    sessions,
    audit,
    limiter,
    bank,
    kyc,
    billing,
    publicBaseUrl: config.publicBaseUrl,
  });
  await app.register(signupRoutes, { enabled: config.signupEnabled ?? false, kyc, sessions, audit, account });
  await app.register(bankNotifyRoutes, { bank });
  await app.register(legalRoutes, {
    operatorName: config.operatorName ?? "ผู้ให้บริการระบบ Bizhub",
    operatorContact: config.operatorContact ?? null,
  });
  await app.register(noticeRoutes, { merchants, payments, slips, audit, publicBaseUrl: config.publicBaseUrl });
  await app.register(adminConsoleRoutes, {
    db,
    account,
    adminToken: config.adminToken,
    merchants,
    payments,
    slips,
    users,
    sessions,
    audit,
    limiter,
    requireAdmin2fa: config.requireAdmin2fa,
    bank,
    kyc,
    billing,
  });
  await app.register(checkoutRoutes, { merchants, payments, slips, omisePublicKey: config.omise?.publicKey ?? null });

  // Each job runs on its own: one that fails (and logs) must never stop the others, above all webhook delivery.
  const jobs: [name: string, run: () => unknown][] = [
    ["expiry sweep", () => payments.sweepExpired()],
    ["card reconciliation", () => payments.reconcileCards()],
    ["slip re-check", () => slips.retryDue()],
    [
      "monthly invoices",
      () => {
        const invoiced = billing.runMonthly();
        if (invoiced) app.log.info({ count: invoiced }, "monthly invoices issued");
      },
    ],
    [
      "maintenance",
      async () => {
        const m = await maintenance.run();
        if (m.backup) app.log.info({ file: m.backup }, "database backup written");
        if (m.purged) app.log.info({ count: m.purged }, "old slip images deleted under the retention policy");
        if (m.uploaded) app.log.info({ count: m.uploaded }, "files copied to off-site backup");
        if (m.offsiteError) app.log.error({ error: m.offsiteError }, "off-site backup failed; will retry");
      },
    ],
    ["webhook delivery", () => webhooks.processDue()],
    ["email delivery", () => email.processDue()],
    ["health watch", () => { health.watch(); }],
  ];
  const runJobs = async () => {
    for (const [name, run] of jobs) {
      try {
        await run();
      } catch (err) {
        app.log.error({ err, job: name }, "background job failed; the other jobs still ran");
      }
    }
    health.jobsRan();
  };

  return { app, db, merchants, payments, webhooks, slips, users, audit, bank, maintenance, billing, push, account, email, refunds, health, runJobs };
}
