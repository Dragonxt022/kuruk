import { onlyDigits } from './nfce';

export interface CepAddress {
  rua: string;
  bairro: string;
  cidade: string;
  uf: string;
  municipioIbge: string;
}

/** Endereço pelo CEP. Passa pelo servidor local porque a página não pode falar com fora. */
export async function lookupCep(cep: string): Promise<CepAddress | null> {
  const digits = onlyDigits(cep);
  if (digits.length !== 8) return null;
  try {
    const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const d = (await res.json()) as Record<string, string | boolean>;
    if (d.erro) return null;
    const s = (k: string) => String(d[k] ?? '');
    return { rua: s('logradouro'), bairro: s('bairro'), cidade: s('localidade'), uf: s('uf'), municipioIbge: s('ibge') };
  } catch {
    return null;
  }
}
