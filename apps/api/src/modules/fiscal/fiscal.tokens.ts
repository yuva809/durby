/** The fiskaly client (real, fake, or null when not configured), and the secret sealer. */
export const FISKALY = Symbol('FISKALY');
export const FISCAL_SECRETS = Symbol('FISCAL_SECRETS');

export interface FiscalSecrets {
  seal(plain: string): string;
  open(sealed: string): string;
}
