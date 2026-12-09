-- Avisos pra Bárbara em áudio (09/12/2026). A nuvem guarda o aviso aqui e o robô do notebook
-- (whatsapp-mcp/cofrinho-bot) fala e manda. Tem nome de cliente e valor: RLS ligado e nenhuma
-- policy, só a chave de serviço lê (a vc_modelos é aberta pra chave pública, por isso não foi pra lá).
create table if not exists public.avisos_voz (
  id bigint generated always as identity primary key,
  texto text not null,
  criado_em timestamptz not null default now(),
  falado_em timestamptz,   -- o robô mandou em áudio
  texto_em timestamptz     -- ninguém falou a tempo, saiu em texto pelo número da loja
);
alter table public.avisos_voz enable row level security;
revoke all on public.avisos_voz from anon, authenticated;
create index if not exists avisos_voz_abertos on public.avisos_voz (criado_em) where falado_em is null and texto_em is null;
-- este projeto não dá permissão sozinho em tabela nova (sem isto a API responde 403)
grant select, insert, update on public.avisos_voz to service_role;
