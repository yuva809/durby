/** The fiskaly client (real, fake, or null when not configured), and the secret sealer. */
export const FISKALY = Symbol('FISKALY');
export const FISCAL_SECRETS = Symbol('FISCAL_SECRETS');
/** `shared`: Durby's own key and organization serve every location (testing only, ADR 0090). */
export const FISCAL_OPTIONS = Symbol('FISCAL_OPTIONS');

export interface FiscalOptions {
  shared: { apiKey: string; apiSecret: string } | null;
}

export interface FiscalSecrets {
  seal(plain: string): string;
  open(sealed: string): string;
}
