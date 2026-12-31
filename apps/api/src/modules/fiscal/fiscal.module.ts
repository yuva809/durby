import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../platform/config';
import { CheckoutService } from './checkout.service';
import { ClosingService } from './closing.service';
import { FiscalSetupService } from './fiscal-setup.service';
import { FiscalController } from './fiscal.controller';
import { FiscalHandlers } from './fiscal.handlers';
import { FiscalSigner } from './fiscal-signer';
import { FISCAL_OPTIONS, FISCAL_SECRETS, FISKALY, type FiscalOptions } from './fiscal.tokens';
import {
  FISKALY_DSFINVK_URL,
  FISKALY_MANAGEMENT_URL,
  FISKALY_SIGN_URL,
  FiskalyHttpClient,
} from './fiskaly.client';
import { SecretBox } from './secret-box';
import { PublicReceiptController } from './public-receipt.controller';
import { ReceiptLinkService } from './receipt-link.service';
import { RefundService } from './refund.service';
import { RefundReader } from './refund-reader';
import { TipReader } from './tip-reader';
import { VoucherService } from './voucher.service';
import { TillService } from './till.service';

/**
 * Fiscal (docs/modules/fiscal.md, ADR 0090): fiskaly SIGN DE cloud TSE. Without FISKALY_API_KEY, FISKALY_API_SECRET
 * and FISCAL_ENCRYPTION_KEY the client is null and the module answers "not configured"; tests provide the fake.
 */
@Module({
  controllers: [FiscalController, PublicReceiptController],
  providers: [
    {
      provide: FISKALY,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.FISKALY_API_KEY && config.FISKALY_API_SECRET
          ? new FiskalyHttpClient(
              { apiKey: config.FISKALY_API_KEY, apiSecret: config.FISKALY_API_SECRET },
              config.FISKALY_SIGN_URL ?? FISKALY_SIGN_URL,
              config.FISKALY_MANAGEMENT_URL ?? FISKALY_MANAGEMENT_URL,
              fetch,
              Date.now,
              config.FISKALY_DSFINVK_URL ?? FISKALY_DSFINVK_URL,
            )
          : null,
    },
    {
      provide: FISCAL_SECRETS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        config.FISCAL_ENCRYPTION_KEY ? new SecretBox(config.FISCAL_ENCRYPTION_KEY) : null,
    },
    {
      provide: FISCAL_OPTIONS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): FiscalOptions => ({
        shared:
          config.FISKALY_SHARED_ORGANIZATION && config.FISKALY_API_KEY && config.FISKALY_API_SECRET
            ? { apiKey: config.FISKALY_API_KEY, apiSecret: config.FISKALY_API_SECRET }
            : null,
      }),
    },
    FiscalSetupService,
    FiscalSigner,
    FiscalHandlers,
    CheckoutService,
    TillService,
    ClosingService,
    RefundService,
    VoucherService,
    ReceiptLinkService,
    TipReader,
    RefundReader,
  ],
  exports: [
    FiscalSetupService,
    FiscalSigner,
    FiscalHandlers,
    FISKALY,
    FISCAL_SECRETS,
    TipReader,
    RefundReader,
  ],
})
export class FiscalModule {}
