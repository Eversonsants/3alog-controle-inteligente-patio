# 3ALOG – Controle Inteligente de Pátio

## O que já está preparado
- Interface web responsiva e identidade visual 3ALOG.
- Tela de login Supabase Auth.
- Estrutura para 6 blocos e quadras com capacidade individual.
- Cadastro de containers com booking e instrução em campos separados, navio, bloco e quadra.
- Consulta, busca, visão das quadras e exportação XLSX/PDF.
- SQL inicial com perfis, permissões RLS e histórico automático.

## Passo 1 – Criar o projeto Supabase
1. Acesse https://supabase.com e crie um projeto novo exclusivo para o Controle de Pátio.
2. No SQL Editor, execute todo o arquivo `supabase/schema.sql`.
3. Em Project Settings > API, copie Project URL e a chave `anon`/`publishable`.
4. Cole os dois valores em `config.js`.

## Passo 2 – Criar usuários
1. No Supabase, abra Authentication > Users e crie os usuários com e-mail e senha temporária.
2. Copie o UUID de cada usuário.
3. No SQL Editor, crie os perfis:
   `insert into public.profiles(id,full_name,role) values ('UUID','Éverson','admin');`
   Para conferentes use `role='conferente'`.
4. O usuário deve trocar a senha temporária após o primeiro acesso (a política de troca será adicionada na próxima etapa).

## Passo 3 – Cadastrar quadras e capacidades
Exemplo:
`insert into public.yard_slots(block_id,name,capacity) select id,'QUADRA 1',28 from public.yard_blocks where name='BLOCO 1';`
Repita para cada quadra, com sua capacidade real. Capacidade NULL significa ainda não configurada.

## Passo 4 – Abrir localmente
Para evitar restrições do navegador, abra a pasta com VS Code e use a extensão Live Server. Acesse o endereço local gerado.

## Segurança
- Nunca coloque a chave `service_role` no navegador ou no GitHub.
- Use somente URL e chave pública anon/publishable no `config.js`.
- RLS deve permanecer habilitado.
- A criação de usuários é feita pelo painel Supabase nesta primeira versão, não por formulário público.

## Observações da primeira versão
O modo de demonstração mostra a interface sem persistência. O login e gravação reais só funcionam depois de configurar o Supabase, executar o SQL e cadastrar perfis/quadras.
A movimentação de quadra na interface inicial é limitada ao mesmo bloco; será ampliada na próxima etapa com validação de capacidade e trilha detalhada.
