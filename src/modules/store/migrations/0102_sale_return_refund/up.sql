-- 0102_sale_return_refund — quanto de cada devolução virou reembolso e quanto abateu dívida.
--
-- Antes a devolução sempre devolvia `total_cents` pela forma escolhida, sem olhar como a
-- venda foi paga: uma venda no carnê ainda não paga podia tirar dinheiro do caixa. Agora a
-- parte devolvida abate primeiro as parcelas em aberto (`debt_reduced_cents`) e só o resto
-- é reembolsado (`refund_cents`), com teto no que o cliente pagou de fato.
-- `refund_cents` NULL = devolução antiga: o reembolso foi o total (quando houve).
ALTER TABLE sale_returns ADD COLUMN refund_cents INTEGER;
ALTER TABLE sale_returns ADD COLUMN debt_reduced_cents INTEGER NOT NULL DEFAULT 0;
