import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import crypto from 'node:crypto';
import { DatabaseService } from '../../common/db/database.service';
import {
  JwtAuthGuard,
  OrgContextGuard,
  RolesGuard,
} from '../../common/guards/auth.guards';
import { Roles } from '../../common/decorators/auth.decorators';
import { env } from '../../config/env';

export function verifyStripeSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k?.trim(), v?.trim()];
    }),
  );
  const timestamp = parts.t;
  const v1 = parts.v1;
  if (!timestamp || !v1) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > toleranceSeconds) {
    return false;
  }

  const payload =
    typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(v1, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

@Controller()
export class BillingController {
  constructor(private readonly db: DatabaseService) {}

  @Get('plans')
  async listPlans() {
    const res = await this.db.query(
      `SELECT id, name, monthly_price_cents AS "monthlyPriceCents",
              max_seats AS "maxSeats", max_workspaces AS "maxWorkspaces",
              max_storage_bytes AS "maxStorageBytes",
              max_monthly_tokens AS "maxMonthlyTokens",
              max_file_size_bytes AS "maxFileSizeBytes",
              features
       FROM plans ORDER BY monthly_price_cents ASC`,
    );
    return { data: res.rows };
  }

  @Get('orgs/:orgId/subscription')
  @UseGuards(JwtAuthGuard, OrgContextGuard)
  async getSubscription(@Param('orgId') orgId: string) {
    const res = await this.db.query(
      `SELECT s.plan_id AS "planId", s.status,
              s.current_period_start AS "currentPeriodStart",
              s.current_period_end AS "currentPeriodEnd",
              s.cancel_at_period_end AS "cancelAtPeriodEnd",
              p.name AS "planName", p.monthly_price_cents AS "monthlyPriceCents",
              p.max_seats AS "maxSeats", p.max_workspaces AS "maxWorkspaces",
              p.max_storage_bytes AS "maxStorageBytes",
              p.max_monthly_tokens AS "maxMonthlyTokens",
              p.max_file_size_bytes AS "maxFileSizeBytes"
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       WHERE s.org_id = $1`,
      [orgId],
    );
    return res.rows[0] ?? null;
  }

  @Post('orgs/:orgId/billing/checkout')
  @UseGuards(JwtAuthGuard, OrgContextGuard, RolesGuard)
  @Roles('owner')
  async createCheckout(
    @Param('orgId') orgId: string,
    @Body() body: { planId: string },
  ) {
    if (!['free', 'pro', 'team'].includes(body.planId)) {
      throw new BadRequestException('Unsupported plan.');
    }

    const planRes = await this.db.query<{
      stripe_price_id: string | null;
      name: string;
    }>(`SELECT stripe_price_id, name FROM plans WHERE id = $1`, [body.planId]);
    const plan = planRes.rows[0];
    if (!plan) throw new BadRequestException('Plan not found.');

    // Sandbox mode when Stripe keys/prices are not configured.
    if (!env.stripeSecretKey || !plan.stripe_price_id) {
      await this.db.query(
        `UPDATE subscriptions
         SET plan_id = $1, status = 'active', cancel_at_period_end = FALSE, updated_at = now()
         WHERE org_id = $2`,
        [body.planId, orgId],
      );
      return { mode: 'sandbox', planId: body.planId, status: 'active' };
    }

    // Create Stripe Checkout Session via official REST API (zero SDK bloat).
    const form = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': plan.stripe_price_id,
      'line_items[0][quantity]': '1',
      success_url: `${env.appUrl}/app?billing=success`,
      cancel_url: `${env.appUrl}/app?billing=canceled`,
      'metadata[orgId]': orgId,
      'metadata[planId]': body.planId,
    });
    const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    if (!stripeRes.ok) {
      throw new BadRequestException('Unable to create Stripe Checkout session.');
    }
    const session = (await stripeRes.json()) as { id: string; url: string };
    return { mode: 'stripe', sessionId: session.id, checkoutUrl: session.url };
  }

  @Post('orgs/:orgId/billing/portal')
  @UseGuards(JwtAuthGuard, OrgContextGuard, RolesGuard)
  @Roles('owner')
  async createPortal(@Param('orgId') orgId: string) {
    if (!env.stripeSecretKey) {
      return { mode: 'sandbox', url: `${env.appUrl}/app` };
    }
    const subRes = await this.db.query<{ stripe_customer_id: string | null }>(
      `SELECT stripe_customer_id FROM subscriptions WHERE org_id = $1`,
      [orgId],
    );
    const customerId = subRes.rows[0]?.stripe_customer_id;
    if (!customerId) {
      throw new BadRequestException('No Stripe customer linked to this organization.');
    }

    const form = new URLSearchParams({
      customer: customerId,
      return_url: `${env.appUrl}/app`,
    });
    const stripeRes = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    if (!stripeRes.ok) {
      throw new BadRequestException('Unable to create Stripe billing portal session.');
    }
    const session = (await stripeRes.json()) as { url: string };
    return { mode: 'stripe', url: session.url };
  }

  @Post('webhooks/stripe')
  @HttpCode(200)
  async stripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
    @Body()
    body: {
      id?: string;
      type?: string;
      data?: {
        object?: {
          id?: string;
          customer?: string;
          status?: string;
          cancel_at_period_end?: boolean;
          current_period_end?: number;
          metadata?: { orgId?: string; planId?: string };
        };
      };
    },
  ) {
    if (env.stripeWebhookSecret) {
      const raw = req.rawBody ?? Buffer.from(JSON.stringify(body ?? {}));
      const valid = verifyStripeSignature(raw, signature, env.stripeWebhookSecret);
      if (!valid) {
        throw new UnauthorizedException({
          code: 'INVALID_STRIPE_SIGNATURE',
          message: 'Webhook signature verification failed.',
        });
      }
    }

    if (!body?.id || !body?.type) {
      return { received: false };
    }

    // Idempotent deduplication by event_id
    const inserted = await this.db.query(
      `INSERT INTO stripe_webhook_events (event_id, type)
       VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [body.id, body.type],
    );
    if (inserted.rowCount === 0) {
      return { received: true, duplicate: true };
    }

    const obj = body.data?.object;
    if (body.type === 'checkout.session.completed' && obj?.metadata?.orgId && obj?.metadata?.planId) {
      await this.db.query(
        `UPDATE subscriptions
         SET plan_id = $1,
             status = 'active',
             stripe_customer_id = COALESCE($2, stripe_customer_id),
             stripe_subscription_id = COALESCE($3, stripe_subscription_id),
             updated_at = now()
         WHERE org_id = $4`,
        [obj.metadata.planId, obj.customer ?? null, obj.id ?? null, obj.metadata.orgId],
      );
    } else if (body.type === 'customer.subscription.updated' && obj?.id) {
      const periodEnd = obj.current_period_end
        ? new Date(obj.current_period_end * 1000)
        : null;
      await this.db.query(
        `UPDATE subscriptions
         SET status = COALESCE($1, status),
             cancel_at_period_end = COALESCE($2, cancel_at_period_end),
             current_period_end = COALESCE($3, current_period_end),
             updated_at = now()
         WHERE stripe_subscription_id = $4`,
        [obj.status ?? null, obj.cancel_at_period_end ?? null, periodEnd, obj.id],
      );
    } else if (body.type === 'customer.subscription.deleted' && obj?.id) {
      await this.db.query(
        `UPDATE subscriptions
         SET plan_id = 'free', status = 'canceled', cancel_at_period_end = FALSE, updated_at = now()
         WHERE stripe_subscription_id = $1`,
        [obj.id],
      );
    }

    return { received: true, type: body.type };
  }
}
