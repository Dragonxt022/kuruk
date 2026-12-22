/** Endereço público do site, sem barra no fim. */
export function siteUrl(): string {
  return (process.env.CLOUD_PUBLIC_URL ?? 'https://kuruk.com.br').replace(/\/+$/, '');
}
